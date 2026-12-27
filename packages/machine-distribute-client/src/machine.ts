import * as os from 'node:os';
import * as path from 'node:path';
import { createDaemonClient, DaemonAuthError, DaemonCommandNotFoundError, DaemonNotRunningError as KitNotRunning } from '@wadeck-app/singleton-daemon-kit';
import { AbortedError, BadAnswerError, DaemonLostError, DaemonNotRunningError, DaemonTooOldError, DistributeRefusedError, fromRefusal, MachineDistributeError, NotDecidedError, SdkTooOldError } from './errors.js';
import { isRefusal, isSubmit, isWatch, KNOWN_MACHINE_STATES, PROTOCOL, type MachineState, type WireMachine, type WireSubmit, type WireWatch } from './protocol.js';
import { majorOf, satisfies } from './semver.js';

export interface MachineOptions {
  /** Config dir of the machine daemon. Default: `MACHINE_CONFIG_DIR`, else `$XDG_CONFIG_HOME/machine`, else `~/.config/machine`. */
  configDir?: string;
  /** How long the daemon may stay unreachable (restart, crash) during a call before `DaemonLostError`. Default 30000. */
  reconnectGraceMs?: number;
  /** Pause between two attempts to reach a daemon that is away. Default 1000. */
  reconnectPauseMs?: number;
}

export interface DistributeOptions {
  /** Body of the command, UTF-8 text. */
  stdin?: string;
  /** Aborting rejects `AbortedError`. The command is NOT cancelled: nothing can be revoked from the log. */
  signal?: AbortSignal;
  /** Called each time the daemon reports a change. For logs and UI; it has no effect on the result. */
  onProgress?: (progress: Progress) => void;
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
}

export interface Machine {
  /** Resolves when every machine awake at submission has finished (applied, refused or failed). Never resolves early, never polls. Per-machine failures are data, not rejections. */
  distribute(command: string, options?: DistributeOptions): Promise<DistributeResult>;
  /** The same result for an id, final or in progress. Does not wait. */
  result(id: string): Promise<DistributeResult>;
}

type Client = { send(command: string, payload?: unknown, opts?: { timeoutMs?: number }): Promise<unknown> };

function defaultConfigDir(): string {
  const fromEnv = process.env['MACHINE_CONFIG_DIR'];
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv;
  const xdg = process.env['XDG_CONFIG_HOME'];
  return path.join(xdg !== undefined && xdg !== '' ? xdg : path.join(os.homedir(), '.config'), 'machine');
}

/** Rejects with `make()` as soon as the signal aborts; the underlying promise is left to finish on its own (the daemon-kit client cannot cancel a request). */
function raceAbort<T>(p: Promise<T>, signal: AbortSignal | undefined, make: () => Error): Promise<T> {
  if (signal === undefined) return p;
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

const toOutcome = (m: WireMachine): MachineOutcome => {
  const known = (KNOWN_MACHINE_STATES as readonly string[]).includes(m.state);
  return {
    machine: m.machine,
    uuid: m.uuid,
    state: known ? (m.state as MachineState) : 'failed',
    code: m.code,
    ...(m.reason !== undefined ? { reason: m.reason } : {}),
    ...(m.fix !== undefined ? { fix: m.fix } : {}),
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
  machines: w.machines.map(toOutcome).sort((a, b) => a.machine.localeCompare(b.machine)),
});

const isUndecided = (w: WireWatch): boolean => w.error !== undefined || w.phase === 'not-decided' || w.phase === 'failed';

function undecided(w: WireWatch): NotDecidedError {
  return new NotDecidedError(w.id, w.error?.message ?? `the daemon reports phase ${w.phase}`, w.error?.fix ?? 'the daemon gave no advice');
}

export function createMachine(options: MachineOptions = {}): Machine {
  const configDir = options.configDir ?? defaultConfigDir();
  const graceMs = options.reconnectGraceMs ?? 30_000;
  const pauseMs = options.reconnectPauseMs ?? 1000;
  const client = createDaemonClient({ configDir, commands: {} }) as unknown as Client;

  /** One request. Translates what the daemon-kit client throws into this SDK's errors; a daemon that is away is `DaemonNotRunningError`, which the wait loop retries. */
  async function send(command: string, payload: unknown, timeoutMs?: number): Promise<unknown> {
    try {
      return await client.send(command, payload, timeoutMs === undefined ? undefined : { timeoutMs });
    } catch (e) {
      if (e instanceof KitNotRunning) throw new DaemonNotRunningError(e.message);
      if (e instanceof DaemonCommandNotFoundError) {
        throw new DaemonTooOldError(`the daemon does not know "${command}": it is older than this SDK (${e.message})`);
      }
      if (e instanceof DaemonAuthError) {
        throw new DistributeRefusedError('daemon-auth', `the daemon refused the token of ${configDir} (${e.message})`, 'another daemon (another config dir) may answer on that port: check the configDir option and `machine status`');
      }
      // a daemon that dies while a request is held cuts the connection: the kit client does not map that to "not running"
      if (e instanceof Error && /socket hang up|ECONNRESET|ECONNREFUSED|EPIPE/.test(e.message)) {
        throw new DaemonNotRunningError(`connection lost (${e.message})`);
      }
      throw new DistributeRefusedError('daemon-error', `the daemon failed on "${command}": ${e instanceof Error ? e.message : String(e)}`, 'check `machine status`, then run the call again');
    }
  }

  async function submit(command: string, stdin: string | undefined, signal: AbortSignal | undefined): Promise<WireSubmit> {
    const sent = send('distributeSubmit', { protocol: PROTOCOL, text: command, ...(stdin !== undefined ? { stdin } : {}) });
    const answer = await raceAbort(sent, signal, () => new AbortedError(undefined, 'submitting'));
    if (isRefusal(answer)) throw fromRefusal(answer);
    if (!isSubmit(answer)) throw new BadAnswerError('distributeSubmit', JSON.stringify(answer));
    const { daemon } = answer;
    if (majorOf(daemon.protocol) < majorOf(PROTOCOL)) {
      throw new DaemonTooOldError(`the daemon speaks distribute protocol ${daemon.protocol}, this SDK needs ${PROTOCOL} or newer`);
    }
    if (!satisfies(PROTOCOL, daemon.accepts)) {
      throw new SdkTooOldError(`the daemon (protocol ${daemon.protocol}) accepts clients ${daemon.accepts}, this SDK speaks ${PROTOCOL}`);
    }
    return answer;
  }

  /** The request timeout must be longer than the daemon hold (the kit client reports a timeout as "not running"). */
  const timeoutFor = (holdMs: number): number => holdMs * 2 + 5000;

  async function watchOnce(id: string, revision: number, timeoutMs: number | undefined, signal: AbortSignal | undefined): Promise<WireWatch | 'retry'> {
    const sent = send('distributeWatch', { protocol: PROTOCOL, id, revision }, timeoutMs);
    const answer = await raceAbort(sent, signal, () => new AbortedError(id, 'waiting'));
    if (isRefusal(answer)) {
      if (answer.code === 'starting') return 'retry';
      throw fromRefusal(answer, id);
    }
    if (!isWatch(answer)) throw new BadAnswerError('distributeWatch', JSON.stringify(answer), id);
    return answer;
  }

  async function follow(id: string, holdMs: number, options: DistributeOptions): Promise<DistributeResult> {
    const { signal, onProgress } = options;
    const timeoutMs = timeoutFor(holdMs);
    let revision = 0;
    let awaySince: number | undefined;
    let lastCause = '';
    for (;;) {
      let w: WireWatch | 'retry';
      try {
        w = await watchOnce(id, revision, timeoutMs, signal);
      } catch (e) {
        if (!(e instanceof DaemonNotRunningError)) throw e;
        w = 'retry';
        lastCause = e.message;
      }
      if (w === 'retry') {
        awaySince ??= Date.now();
        if (Date.now() - awaySince > graceMs) throw new DaemonLostError(id, graceMs, lastCause || 'the daemon is still starting');
        await pause(pauseMs, signal, () => new AbortedError(id, 'waiting'));
        continue;
      }
      awaySince = undefined;
      if (onProgress !== undefined && w.revision !== revision) {
        const awaiting = w.machines.filter((m) => m.state === 'awaiting').map((m) => m.machine);
        onProgress({ phase: w.phase, awaiting, ...(w.reason !== undefined ? { reason: w.reason } : {}) });
      }
      if (w.final) {
        if (isUndecided(w)) throw undecided(w);
        return toResult(w);
      }
      revision = w.revision;
    }
  }

  return {
    async distribute(command, opts = {}) {
      if (opts.signal?.aborted === true) throw new AbortedError(undefined, 'before');
      const sub = await submit(command, opts.stdin, opts.signal);
      return follow(sub.id, sub.daemon.watchHoldMs, opts);
    },

    async result(id) {
      // revision 0 is always behind the state: the daemon answers at once, so the default request timeout is enough
      const w = await watchOnce(id, 0, undefined, undefined);
      if (w === 'retry') {
        throw new MachineDistributeError('starting', 'the daemon log is still starting', 'ask again in a moment', id);
      }
      if (isUndecided(w)) throw undecided(w);
      return toResult(w);
    },
  };
}
