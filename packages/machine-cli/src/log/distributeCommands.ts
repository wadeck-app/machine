import type { Attachment, AwaitMachineOutcome, DistributePrediction } from '@wadeck-app/machine-core';
import type { BlobSubmit } from '../blobs/blobSubmit.js';
import { COMMAND_MAX, refusalOf } from '../distributePrecheck.js';
import type { AttachmentSupport } from './attachmentSupport.js';
import type { AwaitTracker } from './awaitTracker.js';
import { checkProtocol, DISTRIBUTE_ACCEPTS, DISTRIBUTE_PROTOCOL, type DistributeErrorCode, type DistributePhase } from './distributeProtocol.js';
import { CMD_TOPIC, type LogNode } from './logService.js';
import type { LogSettings } from './logSettings.js';
import { actorNameProblem, getErrorMessage } from '@wadeck-app/machine-core';

// The daemon commands of the awaited call (awaited-call.md section 3, docs/distribute-protocol.md): `distributeSubmit` starts it, `distributeWatch` is a HELD request
// that the daemon ends when the state of the call changes, so the caller never polls, `distributeRelease` ends the held request of one caller that gave up. All are token-gated like every daemon command (hard rule 2).

export interface DistributeRefusal {
  ok: false;
  code: DistributeErrorCode;
  message: string;
  fix: string;
}

export type DistributeSubmitAnswer = { ok: true; id: string; daemon: { protocol: string; accepts: string }; /** Machines that sent no allow list yet: the command may be refused there. */ notChecked?: string[]; /** A message to an actor that a machine would not allow yet: submitted, each text names the cause and the fix. */ warnings?: string[] } | DistributeRefusal;

export type DistributeWatchAnswer =
  | {
      ok: true;
      protocol: string;
      id: string;
      /** Ask again with this value: the next answer is held, with no timeout, until the state moves past it. */
      revision: number;
      phase: DistributePhase;
      /** No awaited machine is left (or the call ended without a decision): stop asking. A late outcome of a sleeper can still change `machines` for a later read. */
      final: boolean;
      complete: boolean;
      index?: number;
      /** Why the command is not decided yet (phase `deciding`). */
      reason?: string;
      machines: AwaitMachineOutcome[];
      /** Uuid of the machine that answers, one of `machines`. */
      self?: string;
      /** Phases `not-decided` and `failed`: the command was not decided, with the cause and the fix. Data, not a refusal. */
      error?: { code: 'not-decided' | 'not-decided-after-attempts'; message: string; fix: string };
    }
  | DistributeRefusal;

export type DistributeReleaseAnswer = { ok: true } | DistributeRefusal;

export interface DistributeCommandsDeps {
  service: () => Pick<LogNode, 'submit' | 'result'> | undefined;
  awaits: () => Pick<AwaitTracker, 'watch' | 'release'> | undefined;
  settings: () => LogSettings;
  /** The pre-check of `machine distribute` (D-LOG-14), `precheckOnDisk` in the daemon. May throw, naming the file. */
  precheck: (text: string, actor?: string) => DistributePrediction;
  /** The attachment store (blobs/blobSubmit.ts); undefined while the daemon starts. */
  files?: () => Pick<BlobSubmit, 'prepare'> | undefined;
  /** Which targets support attachments (attachmentSupport.ts); undefined while the daemon starts: a submit with files then waits, it is never sent unchecked. */
  support?: () => Pick<AttachmentSupport, 'refusal'> | undefined;
}

const refuse = (code: DistributeErrorCode, message: string, fix: string): DistributeRefusal => ({ ok: false, code, message, fix });
const starting = (): DistributeRefusal => refuse('starting', 'the log of the daemon is still starting', 'ask again in a moment');
const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isWatcher = (x: unknown): x is string => typeof x === 'string' && x !== '' && x.length <= 64;

export function distributeCommands(deps: DistributeCommandsDeps): { distributeSubmit: (payload?: unknown) => Promise<DistributeSubmitAnswer>; distributeWatch: (payload?: unknown) => Promise<DistributeWatchAnswer>; distributeRelease: (payload?: unknown) => Promise<DistributeReleaseAnswer> } {
  let watchers = 0;
  return {
    async distributeSubmit(payload) {
      const p = isObject(payload) ? payload : {};
      const proto = checkProtocol(p['protocol']);
      if (!proto.ok) {
        return { ok: false, code: proto.code, message: proto.message, fix: proto.fix };
      }
      const service = deps.service();
      if (service === undefined) {
        return starting();
      }
      const text = p['text'];
      if (typeof text !== 'string' || text.length < 1 || text.length > COMMAND_MAX || !/^[\x20-\x7e]+$/.test(text)) {
        return refuse('invalid-command', `the command must be 1 to ${COMMAND_MAX} printable ASCII characters: every machine would refuse it. Nothing was submitted.`, 'put the data in the body (stdin), or a reference (an id) in the text');
      }
      if (p['stdin'] !== undefined && typeof p['stdin'] !== 'string') {
        return refuse('invalid-request', 'the "stdin" field must be a UTF-8 text', 'send the body as a string (JSON text), or omit it');
      }
      const actor = p['actor'];
      if (actor !== undefined && actorNameProblem(actor) !== undefined) {
        return refuse('invalid-request', `the "actor" field: ${actorNameProblem(actor)}`, 'send the name of an actor of the targets, or omit it for a command');
      }
      if (p['attachments'] !== undefined && actor === undefined) {
        return refuse('attachments-need-actor', 'attachments go to an actor, not to a command. Nothing was submitted.', 'add the actor: machine distribute --actor <name> --attach <file> -- <command>');
      }
      const args: { text: string; stdin?: string; actor?: string; attachments?: Attachment[] } = { text, ...(typeof p['stdin'] === 'string' ? { stdin: p['stdin'] } : {}), ...(actor === undefined ? {} : { actor: actor as string }) };
      const tooLarge = (): DistributeRefusal | undefined => {
        const max = deps.settings().maxCommandBytes;
        const size = Buffer.byteLength(JSON.stringify(args));
        return size > max
          ? refuse('command-too-large', `the command is ${size} bytes, the limit is ${max} (log.maxCommandBytes of log-settings.json, counted as JSON). Nothing was submitted.`, 'send a reference (an id) and keep the data outside the log, or raise maxCommandBytes (229376 at most) in log-settings.json on this machine')
          : undefined;
      };
      const large = tooLarge();
      if (large !== undefined) {
        return large;
      }
      let predicted: DistributePrediction;
      try {
        predicted = deps.precheck(text, args.actor);
      } catch (e) {
        return refuse('precheck-failed', getErrorMessage(e), 'fix the file named above, then run the call again');
      }
      const refusal = refusalOf(predicted, text, args.actor);
      if (refusal !== undefined && args.actor === undefined) {
        return refuse('not-allowed', refusal.message, refusal.fix);
      }
      // the files last: a call refused for another reason copies nothing
      let release = (): void => undefined;
      if (p['attachments'] !== undefined) {
        const files = deps.files?.();
        const support = deps.support?.();
        if (files === undefined || support === undefined) {
          return starting();
        }
        let unsupported;
        try {
          unsupported = await support.refusal();
        } catch (e) {
          return refuse('precheck-failed', getErrorMessage(e), 'fix the file named above, then run the call again');
        }
        if (unsupported !== undefined) {
          return refuse('attachments-unsupported', unsupported.message, unsupported.fix);
        }
        const prepared = files.prepare(p['attachments'], actor as string);
        if (!prepared.ok) {
          return prepared;
        }
        release = prepared.release;
        args.attachments = prepared.attachments;
      }
      let id: string;
      try {
        const grown = tooLarge();
        if (grown !== undefined) {
          return grown;
        }
        id = (await service.submit({ topic: CMD_TOPIC, args }, { awaited: true })).id;
      } catch (e) {
        return refuse('submit-failed', `the daemon did not accept the command: ${getErrorMessage(e)}`, 'check that the daemon runs (`machine status`), then run the call again');
      } finally {
        release();
      }
      return { ok: true, id, daemon: { protocol: DISTRIBUTE_PROTOCOL, accepts: DISTRIBUTE_ACCEPTS }, ...(predicted.unknown.length > 0 ? { notChecked: predicted.unknown } : {}), ...(refusal === undefined ? {} : { warnings: [`${refusal.message}\nFix: ${refusal.fix}`] }) };
    },

    async distributeWatch(payload) {
      const p = isObject(payload) ? payload : {};
      const proto = checkProtocol(p['protocol']);
      if (!proto.ok) {
        return { ok: false, code: proto.code, message: proto.message, fix: proto.fix };
      }
      const awaits = deps.awaits();
      if (awaits === undefined) {
        return starting();
      }
      const id = p['id'];
      const revision = p['revision'];
      const watcher = p['watcher'];
      if (typeof id !== 'string' || id === '' || typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0 || (watcher !== undefined && !isWatcher(watcher))) {
        return refuse('invalid-request', 'expected { protocol, id: "<proposalId>", revision: <whole number >= 0>, watcher?: "<1 to 64 characters>" }', 'ask with revision 0 first, then with the revision of the last answer');
      }
      const s = deps.settings();
      if (watchers >= s.awaitMaxWatchers) {
        return refuse('too-many-watchers', `${watchers} held requests are already open (log.awaitMaxWatchers is ${s.awaitMaxWatchers})`, 'close the watchers you do not need, or raise log.awaitMaxWatchers in log-settings.json');
      }
      watchers++;
      let read;
      try {
        read = await awaits.watch(id, revision, watcher);
      } finally {
        watchers--;
      }
      if (read === undefined) {
        return refuse('unknown-await', `no awaited call ${id} on this machine: it was not submitted here, or it is older than log.resultHistory, or the daemon restarted before it started`, `read the command with \`machine distribute result ${id}\`; submit again only when that says it was never decided`);
      }
      const { view } = read;
      const base = { ok: true as const, protocol: DISTRIBUTE_PROTOCOL, id, revision: read.revision, final: read.settled, self: read.self };
      if (read.failure !== undefined) {
        return { ...base, phase: 'failed', complete: false, machines: view.kind === 'result' ? view.result.machines : [], error: { code: 'not-decided-after-attempts', message: read.failure.cause, fix: read.failure.fix } };
      }
      if (view.kind === 'not-decided') {
        return { ...base, phase: 'not-decided', complete: false, machines: [], error: { code: 'not-decided', message: view.message, fix: view.fix } };
      }
      const { result } = view;
      const phase: DistributePhase = read.settled ? 'final' : result.index !== undefined ? 'applying' : 'deciding';
      const reason = phase === 'deciding' ? deps.service()?.result(id).reason : undefined;
      return { ...base, phase, complete: result.complete, ...(result.index !== undefined ? { index: result.index } : {}), ...(reason !== undefined ? { reason } : {}), machines: result.machines };
    },

    async distributeRelease(payload) {
      const p = isObject(payload) ? payload : {};
      const proto = checkProtocol(p['protocol']);
      if (!proto.ok) {
        return { ok: false, code: proto.code, message: proto.message, fix: proto.fix };
      }
      const awaits = deps.awaits();
      if (awaits === undefined) {
        return starting();
      }
      const watcher = p['watcher'];
      if (!isWatcher(watcher)) {
        return refuse('invalid-request', 'expected { protocol, watcher: "<1 to 64 characters>" }', 'send the watcher given to distributeWatch');
      }
      awaits.release(watcher);
      return { ok: true };
    },
  };
}

/**
 * The clock of the origin side: runs `step` (ceiling, liveness probes of the silent machines) every `log.awaitProbeIntervalMs`, only while a call is open. Returns the stop
 * function. A failing pass is logged and the next one runs.
 */
export function startAwaitTimer(awaits: Pick<AwaitTracker, 'open' | 'step'>, settings: () => LogSettings, log: (line: string) => void): () => void {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  const arm = (): void => {
    timer = setTimeout(() => {
      const next = (): void => {
        if (!stopped) {
          arm();
        }
      };
      if (awaits.open().length === 0) {
        next();
        return;
      }
      awaits.step().catch((e: unknown) => log(`[warn] log: the awaited calls could not be checked: ${getErrorMessage(e)}`)).finally(next);
    }, settings().awaitProbeIntervalMs);
    timer.unref();
  };
  arm();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
