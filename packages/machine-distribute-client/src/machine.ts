import { randomUUID } from 'node:crypto';
import * as os from 'node:os';
import * as path from 'node:path';
import { createDaemonClient, DaemonAuthError, DaemonCommandNotFoundError, DaemonNotRunningError as KitNotRunning } from '@wadeck-app/singleton-daemon-kit';
import { AbortedError, BadAnswerError, DaemonLostError, DaemonNotRunningError, DaemonTooOldError, DistributeRefusedError, fromRefusal, getErrorMessage, MachineDistributeError, NotDecidedError, SdkTooOldError, StartingError } from './errors.js';
import { isActorStatus, isBlobStatus, isRefusal,isSubmit, isWatch, KNOWN_MACHINE_STATES, PROTOCOL, type ActorQueueStatus, type MachineState,type WireMachine, type WireSubmit, type WireWatch } from './protocol.js';
import { majorOf, satisfies } from './semver.js';

export interface MachineOptions {
  /** Config dir of the machine daemon. Default: `MACHINE_CONFIG_DIR`, else `$XDG_CONFIG_HOME/machine`, else `~/.config/machine`. */
  configDir?: string;
  /** How long the daemon may stay unreachable (restart, crash) during a call before `DaemonLostError`. Default 30000. */
  reconnectGraceMs?: number;
  /** Pause between two attempts to reach a daemon that is away. Default 1000. */
  reconnectPauseMs?: number;
}

export interface DistributeOptions extends MachineOptions {
  /** Body of the command, UTF-8 text. */
  stdin?: string;
  /** Makes `command` a message queued for this actor on every machine, never run in a shell. A daemon without actors rejects `DaemonTooOldError`: nothing is submitted. */
  actor?: string;
  /**
   * Files carried by the message (needs `actor`), 10 at most, 10 MiB each; a relative path is resolved against the working directory, `name` defaults to the file name.
   * The daemon copies them before the call waits (`onSubmitted`): the sources may then be deleted. A daemon without attachments rejects `DaemonTooOldError`: nothing is submitted.
   */
  attachments?: { path: string; name?: string }[];
  /** Aborting rejects `AbortedError`. The command is NOT cancelled: nothing can be revoked from the log. */
  signal?: AbortSignal;
  /** Called each time the daemon reports a change. For logs and UI; it has no effect on the result. */
  onProgress?: (progress: Progress) => void;
  /**
   * Called once with the id of the command, right after the daemon accepted it and before the call waits: print it so an interrupted or undecided call can be read later with `result(id)`.
   * `warnings`, only when there are some: show them now, a blocked message keeps the call waiting.
   */
  onSubmitted?: (id: string, warnings?: string[]) => void;
}

export interface Progress {
  phase: string;
  /** Names of the machines still applying. */
  awaiting: string[];
  /** Why the command is not decided yet (phase `deciding`). */
  reason?: string;
}

export interface MachineOutcome {
  machine: string;
  uuid: string;
  /** An unknown state of a newer daemon is reported as `failed`, never as `applied`. */
  state: MachineState;
  /** Opaque, stable code (`ok`, `refused`, `exit-nonzero`, `no-answer`, ...): a newer daemon may send new ones. */
  code: string;
  reason?: string;
  fix?: string;
  /** States `blocked` and `unavailable`: the id of the message at the head of the actor queue (the id of this call, or of an earlier one). */
  blockedOn?: string;
  /** Whether this entry is the calling machine. Absent when the daemon is too old to say. */
  self?: boolean;
  exit?: number;
  divergent: boolean;
  divergentSince?: number;
  startedAt?: string;
  durationMs?: number;
}

export interface DistributeResult {
  id: string;
  /** Log slot, known once decided. */
  index?: number;
  /** No machine is still awaited (unreachable and sleeping ones are terminal). */
  complete: boolean;
  machines: MachineOutcome[];
  /** From the submit of `distribute` (never from `result(id)`): a message to an actor that a machine would not allow yet, with the cause and the fix. */
  warnings?: string[];
}

interface Ctx {
  configDir: string;
  graceMs: number;
  pauseMs: number;
  client: Client;
}

type Client = { send(command: string, payload?: unknown, opts?: { timeoutMs?: number }): Promise<unknown> };

function defaultConfigDir(): string {
  const fromEnv = process.env['MACHINE_CONFIG_DIR'];
  if (fromEnv !== undefined && fromEnv !== '') {
    return fromEnv;
  }
  const xdg = process.env['XDG_CONFIG_HOME'];
  // violations-suppress: shared/no-out-of-repo-path the daemon's config folder lives in the user's home by design (MACHINE_CONFIG_DIR overrides)
  return path.join(xdg !== undefined && xdg !== '' ? xdg : path.join(os.homedir(), '.config'), 'machine');
}

/** Rejects with `make()` as soon as the signal aborts; the underlying promise is left to finish on its own (the daemon-kit client cannot cancel a request). */
function raceAbort<T>(p: Promise<T>, signal: AbortSignal | undefined, make: () => Error): Promise<T> {
  if (signal === undefined) {
    return p;
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(make());
    if (signal.aborted) {
      p.catch(() => undefined);
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

function pause(ms: number, signal: AbortSignal | undefined, make: () => Error): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const wait = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  return raceAbort(wait, signal, make).finally(() => clearTimeout(timer));
}

const toOutcome = (m: WireMachine, self: string | undefined): MachineOutcome => {
  const known = (KNOWN_MACHINE_STATES as readonly string[]).includes(m.state);
  return {
    machine: m.machine,
    uuid: m.uuid,
    state: known ? (m.state as MachineState) : 'failed',
    code: m.code,
    ...(m.reason !== undefined ? { reason: m.reason } : {}),
    ...(m.fix !== undefined ? { fix: m.fix } : {}),
    ...(m.blockedOn !== undefined ? { blockedOn: m.blockedOn } : {}),
    ...(self !== undefined ? { self: m.uuid === self } : {}),
    ...(m.exit !== undefined ? { exit: m.exit } : {}),
    divergent: m.divergent,
    ...(m.divergentSince !== undefined ? { divergentSince: m.divergentSince } : {}),
    ...(m.startedAt !== undefined ? { startedAt: m.startedAt } : {}),
    ...(m.durationMs !== undefined ? { durationMs: m.durationMs } : {}),
  };
};

const toResult = (w: WireWatch): DistributeResult => ({
  id: w.id,
  ...(w.index !== undefined ? { index: w.index } : {}),
  complete: w.complete,
  machines: w.machines.map((m) => toOutcome(m, w.self)).sort((a, b) => a.machine.localeCompare(b.machine)),
});

const isUndecided = (w: WireWatch): boolean => w.error !== undefined || w.phase === 'not-decided' || w.phase === 'failed';

function undecided(w: WireWatch): NotDecidedError {
  return new NotDecidedError(w.id, w.error?.message ?? `the daemon reports phase ${w.phase}`, w.error?.fix ?? 'the daemon gave no advice');
}

/** Per-call context. The kit client keeps nothing (it re-reads the port file and token on every send), so building it per call is free. */
function context(options: MachineOptions): Ctx {
  const configDir = options.configDir ?? defaultConfigDir();
  return {
    configDir,
    graceMs: options.reconnectGraceMs ?? 30_000,
    pauseMs: options.reconnectPauseMs ?? 1000,
    client: createDaemonClient({ configDir, commands: {} }) as unknown as Client,
  };
}

/** One request. Translates what the daemon-kit client throws into this SDK's errors; a daemon that is away is `DaemonNotRunningError`, which the wait loop retries. */
async function send(ctx: Ctx, command: string, payload: unknown, timeoutMs?: number): Promise<unknown> {
  try {
    return await ctx.client.send(command, payload, timeoutMs === undefined ? undefined : { timeoutMs });
  } catch (e) {
    if (e instanceof KitNotRunning) {
      throw new DaemonNotRunningError(getErrorMessage(e));
    }
    if (e instanceof DaemonCommandNotFoundError) {
      throw new DaemonTooOldError(`the daemon does not know "${command}": it is older than this SDK (${getErrorMessage(e)})`);
    }
    if (e instanceof DaemonAuthError) {
      throw new DistributeRefusedError('daemon-auth', `the daemon refused the token of ${ctx.configDir} (${getErrorMessage(e)})`, 'another daemon (another config dir) may answer on that port: check the configDir option and `machine status`');
    }
    // a daemon that dies while a request is held cuts the connection: the kit client does not map that to "not running"
    if (e instanceof Error && /socket hang up|ECONNRESET|ECONNREFUSED|EPIPE/.test(getErrorMessage(e))) {
      throw new DaemonNotRunningError(`connection lost (${getErrorMessage(e)})`);
    }
    throw new DistributeRefusedError('daemon-error', `the daemon failed on "${command}": ${getErrorMessage(e)}`, 'check `machine status`, then run the call again');
  }
}

/** The actor queues of this daemon. A daemon without actor support does not know the command. */
async function readActors(ctx: Ctx): Promise<ActorQueueStatus[]> {
  const answer = await send(ctx, 'actorStatus', undefined);
  if (!isActorStatus(answer)) {
    throw new BadAnswerError('actorStatus', JSON.stringify(answer));
  }
  if (!answer.ok) {
    // its only refusal: the log of the daemon is not up yet
    throw new StartingError(answer.message, 'ask again in a moment');
  }
  return answer.actors;
}

/** A daemon from before actors ignores the `actor` field and would run the text as a shell command: it is asked for its queues before anything is sent. */
async function requireActors(ctx: Ctx, signal: AbortSignal | undefined): Promise<void> {
  try {
    await raceAbort(readActors(ctx), signal, () => new AbortedError(undefined, 'before'));
  } catch (e) {
    if (e instanceof DaemonTooOldError) {
      throw new DaemonTooOldError(`the daemon has no actor support, so nothing was submitted: ${getErrorMessage(e)}`);
    }
    throw e;
  }
}

/** A daemon from before attachments ignores the field and would deliver the message without its files: it is asked for its store before anything is sent. */
async function requireAttachments(ctx: Ctx, signal: AbortSignal | undefined): Promise<void> {
  let answer: unknown;
  try {
    answer = await raceAbort(send(ctx, 'blobStatus', { protocol: PROTOCOL }), signal, () => new AbortedError(undefined, 'before'));
  } catch (e) {
    if (e instanceof DaemonTooOldError) {
      throw new DaemonTooOldError(`the daemon has no attachment support, so nothing was submitted: ${getErrorMessage(e)}`);
    }
    throw e;
  }
  if (!isBlobStatus(answer)) {
    throw new BadAnswerError('blobStatus', JSON.stringify(answer));
  }
  if (!answer.ok) {
    throw new StartingError(answer.message, 'ask again in a moment');
  }
}

async function submit(ctx: Ctx, command: string, options: DistributeOptions): Promise<WireSubmit> {
  const { stdin, actor, signal } = options;
  if (actor !== undefined) {
    await requireActors(ctx, signal);
  }
  // the daemon runs elsewhere: it gets absolute paths
  const attachments = options.attachments?.map((a) => ({ ...a, path: path.resolve(a.path) }));
  if (attachments !== undefined) {
    await requireAttachments(ctx, signal);
  }
  const sent = send(ctx, 'distributeSubmit', { protocol: PROTOCOL, text: command, ...(stdin !== undefined ? { stdin } : {}), ...(actor !== undefined ? { actor } : {}), ...(attachments !== undefined ? { attachments } : {}) });
  const answer = await raceAbort(sent, signal, () => new AbortedError(undefined, 'submitting'));
  if (isRefusal(answer)) {
    throw fromRefusal(answer);
  }
  if (!isSubmit(answer)) {
    throw new BadAnswerError('distributeSubmit', JSON.stringify(answer));
  }
  const { daemon } = answer;
  if (majorOf(daemon.protocol) < majorOf(PROTOCOL)) {
    throw new DaemonTooOldError(`the daemon speaks distribute protocol ${daemon.protocol}, this SDK needs ${PROTOCOL} or newer`);
  }
  if (!satisfies(PROTOCOL, daemon.accepts)) {
    throw new SdkTooOldError(`the daemon (protocol ${daemon.protocol}) accepts clients ${daemon.accepts}, this SDK speaks ${PROTOCOL}`);
  }
  return answer;
}

/** Ends the held request of `watcher` so that its connection does not keep this process alive. The call has already rejected: a failure is a warning, not an error. */
async function release(ctx: Ctx, watcher: string): Promise<void> {
  let cause: string;
  try {
    const answer = await send(ctx, 'distributeRelease', { protocol: PROTOCOL, watcher });
    if (!isRefusal(answer)) {
      return;
    }
    cause = `${answer.message}. ${answer.fix}`;
  } catch (e) {
    // a daemon that is gone has closed the held request already
    if (e instanceof DaemonNotRunningError) {
      return;
    }
    cause = e instanceof MachineDistributeError ? `${getErrorMessage(e)}. ${e.fix}` : getErrorMessage(e);
  }
  process.emitWarning(`distributeRelease failed: the aborted request stays open, and keeps this process alive, until the call changes or ends: ${cause}`);
}

async function watchOnce(ctx: Ctx, id: string, revision: number, signal: AbortSignal | undefined, watcher?: string): Promise<WireWatch | 'retry'> {
  if (signal?.aborted === true) {
    throw new AbortedError(id, 'waiting');
  }
  // timeoutMs 0: the daemon holds the request until the state changes, a daemon that dies closes the socket
  const sent = send(ctx, 'distributeWatch', { protocol: PROTOCOL, id, revision, ...(watcher !== undefined ? { watcher } : {}) }, 0);
  if (signal !== undefined && watcher !== undefined) {
    const onAbort = (): void => void release(ctx, watcher);
    signal.addEventListener('abort', onAbort, { once: true });
    const done = (): void => signal.removeEventListener('abort', onAbort);
    sent.then(done, done);
  }
  const answer = await raceAbort(sent, signal, () => new AbortedError(id, 'waiting'));
  if (isRefusal(answer)) {
    if (answer.code === 'starting') {
      return 'retry';
    }
    throw fromRefusal(answer, id);
  }
  if (!isWatch(answer)) {
    throw new BadAnswerError('distributeWatch', JSON.stringify(answer), id);
  }
  return answer;
}

async function follow(ctx: Ctx, id: string, options: DistributeOptions): Promise<DistributeResult> {
  const { signal, onProgress } = options;
  let revision = 0;
  let awaySince: number | undefined;
  let lastCause = '';
  const watcher = randomUUID();
  for (;;) {
    let w: WireWatch | 'retry';
    try {
      w = await watchOnce(ctx, id, revision, signal, watcher);
    } catch (e) {
      if (!(e instanceof DaemonNotRunningError)) {
        throw e;
      }
      w = 'retry';
      lastCause = getErrorMessage(e);
    }
    if (w === 'retry') {
      awaySince ??= Date.now();
      if (Date.now() - awaySince > ctx.graceMs) {
        throw new DaemonLostError(id, ctx.graceMs, lastCause || 'the daemon is still starting');
      }
      await pause(ctx.pauseMs, signal, () => new AbortedError(id, 'waiting'));
      continue;
    }
    awaySince = undefined;
    if (onProgress !== undefined && w.revision !== revision) {
      const awaiting = w.machines.filter((m) => m.state === 'awaiting').map((m) => m.machine);
      onProgress({ phase: w.phase, awaiting, ...(w.reason !== undefined ? { reason: w.reason } : {}) });
    }
    if (w.final) {
      if (isUndecided(w)) {
        throw undecided(w);
      }
      return toResult(w);
    }
    revision = w.revision;
  }
}

/** Resolves when every machine awake at submission has finished (applied, refused or failed). Never resolves early, never polls. Per-machine failures are data, not rejections. */
export async function distribute(command: string, options: DistributeOptions = {}): Promise<DistributeResult> {
  if (options.signal?.aborted === true) {
    throw new AbortedError(undefined, 'before');
  }
  const ctx = context(options);
  const sub = await submit(ctx, command, options);
  if (sub.warnings === undefined) {
    options.onSubmitted?.(sub.id);
    return follow(ctx, sub.id, options);
  }
  options.onSubmitted?.(sub.id, sub.warnings);
  return { ...(await follow(ctx, sub.id, options)), warnings: sub.warnings };
}

/** The actor queues of THIS machine (blocked head, waiting messages). Does not wait. */
export async function actorQueues(options: MachineOptions = {}): Promise<ActorQueueStatus[]> {
  return readActors(context(options));
}

/** The same result for an id, final or in progress. Does not wait. */
export async function result(id: string, options: MachineOptions = {}): Promise<DistributeResult> {
  // revision 0 is always behind the state: the daemon answers at once
  const w = await watchOnce(context(options), id, 0, undefined);
  if (w === 'retry') {
    throw new MachineDistributeError('starting', 'the daemon log is still starting', 'ask again in a moment', id);
  }
  if (isUndecided(w)) {
    throw undecided(w);
  }
  return toResult(w);
}
