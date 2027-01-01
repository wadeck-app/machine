import { existsSync, readFileSync, unwatchFile, watchFile, type Stats } from 'node:fs';
import { join } from 'node:path';
import { actorNameProblem, authorizeInShells, batchAllowFix, getErrorMessage, parseActorSettings, type ActorMessage, type ActorQueueStep, type ActorSettings, type Json, type PolicyBody, type PolicyMode, type Shell } from '@wadeck-app/machine-core';
import type { FilesGate } from '../blobs/blobFeeder.js';
import { noPolicyMessage } from '../noPolicy.js';
import { inputRefusal, type AuditSink, type UsageStore } from '../peerService.js';
import { ActorHost, type ActorStatus } from './actorHost.js';
import { actorsFile, readActors } from './actorStore.js';
import type { LogNode } from './logService.js';

// The actor host as the daemon wires it: definitions from actors.json (local, unsigned), allow checks from the signed policy of THIS machine, settings from
// actor-settings.json, ends told to the log.

export const actorSettingsFile = (configDir: string): string => join(configDir, 'actor-settings.json');

export function readActorSettings(configDir: string): (actor: string) => ActorSettings {
  const file = actorSettingsFile(configDir);
  try {
    return parseActorSettings(existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined);
  } catch (e) {
    throw new Error(`${file} is invalid (${getErrorMessage(e)}). Fix: correct that file, or delete it to use the defaults; no message is delivered until then`);
  }
}

/** Calls `onChange` when actors.json is created, changed or removed (a stat every `intervalMs`: a hand edit counts too). Returns the stop. */
export function watchActors(configDir: string, onChange: () => void, intervalMs = 2000): () => void {
  return watchSettingsFile(actorsFile(configDir), onChange, intervalMs);
}

/** Calls `onChange` when the file is created, changed or removed. Returns the stop. */
export function watchSettingsFile(file: string, onChange: () => void, intervalMs = 2000): () => void {
  const listener = (now: Stats, before: Stats): void => {
    if (now.mtimeMs !== before.mtimeMs || now.size !== before.size) {
      onChange();
    }
  };
  watchFile(file, { interval: intervalMs, persistent: false }, listener);
  return () => unwatchFile(file, listener);
}

export interface ActorDaemonDeps {
  configDir: string;
  self: { name: string };
  policy: () => PolicyBody | undefined;
  policyMode: () => PolicyMode;
  usage: UsageStore;
  audit: AuditSink;
  /** Epoch seconds. */
  now: () => number;
  settle: LogNode['settleDeferred'];
  log: (line: string) => void;
  platform?: 'windows' | 'posix';
  /** The files of a message (blobs/blobFeeder.ts). Without it a message with files is blocked. */
  files?: { gate: (actor: string, message: ActorMessage) => FilesGate };
  /** A message left a queue: what it held in the attachment store is free. */
  onRemoved?: () => void;
}

/** The decision of the signed policy of this machine for a queued message. */
function judge(deps: ActorDaemonDeps, policy: PolicyBody, actor: string, message: ActorMessage, count: (key: string) => number) {
  const platform = deps.platform ?? (process.platform === 'win32' ? 'windows' : 'posix');
  const shells: Shell[] = platform === 'windows' ? ['cmd', 'ps'] : ['sh', 'bash', 'ps'];
  return authorizeInShells(policy, message.author, message.command, shells, deps.now(), count, deps.policyMode(), deps.self.name, platform, actor);
}

/** Whether the policy allows the message and its input, without consuming a call. */
export function mayDeliver(deps: ActorDaemonDeps, actor: string, message: ActorMessage): boolean {
  const policy = deps.policy();
  if (policy === undefined) {
    return false;
  }
  const judged = judge(deps, policy, actor, message, () => 0);
  return judged.allowed && inputRefusal(judged.decision.entry, message.stdin === undefined ? undefined : Buffer.from(message.stdin, 'utf8'), undefined) === undefined;
}

export type ActorAnswer = { ok: true; actors: ActorStatus[] } | { ok: false; message: string };

/** The local commands of the daemon behind `machine distribute status`, `retry` and `skip`. */
export function actorCommands(host: () => ActorHost | undefined): Record<'actorStatus' | 'actorRetry' | 'actorSkip', (payload?: unknown) => Promise<ActorAnswer>> {
  const run = async (act: (h: ActorHost) => void): Promise<ActorAnswer> => {
    const h = host();
    if (h === undefined) {
      return { ok: false, message: 'the daemon is still starting: ask again in a moment' };
    }
    try {
      act(h);
      return { ok: true, actors: h.status() };
    } catch (e) {
      return { ok: false, message: getErrorMessage(e) };
    }
  };
  const operate = (kind: 'retry' | 'skip') => (payload?: unknown) => {
    const p = (payload ?? {}) as { actor?: unknown; id?: unknown };
    const { actor, id } = p;
    if (typeof actor !== 'string' || typeof id !== 'string' || actorNameProblem(actor) !== undefined) {
      return Promise.resolve<ActorAnswer>({ ok: false, message: `expected an actor name and a message id: machine distribute ${kind} <actor> <id>` });
    }
    return run((h) => h[kind](actor, id));
  };
  return { actorStatus: () => run(() => undefined), actorRetry: operate('retry'), actorSkip: operate('skip') };
}

export function createActorHost(deps: ActorDaemonDeps): ActorHost {
  const audit = (record: Record<string, Json>): void => deps.audit.write({ ts: new Date(deps.now() * 1000).toISOString(), ...record });

  const settle = (id: string, outcome: Parameters<LogNode['settleDeferred']>[1]): void =>
    void deps.settle(id, outcome).catch((e) => deps.log(`[warn] actor: the outcome of ${id} was not recorded (${getErrorMessage(e)}). Fix the cause named there; \`machine distribute status\` still shows the queue`));

  // a blocked head is told again at each change of its queue: one audit line per failed delivery
  const auditedBlocks = new Set<string>();

  const onStep = (actor: string, step: ActorQueueStep): void => {
    const { removed, state } = step;
    const failed = state.head.block?.code;
    const failedId = state.items[0]?.id;
    // only after a delivery: a block of the gate (no definition, not allowed) has no `accepted` line to end
    if (failedId !== undefined && (failed === 'failed' || failed === 'attempts-exhausted') && !auditedBlocks.has(`${failedId}:${state.head.attempts}`)) {
      auditedBlocks.add(`${failedId}:${state.head.attempts}`);
      // the code only: the reason of an actor is its own text and stays out of the audit log
      audit({ event: 'actor-blocked', id: failedId, actor, code: failed });
    }
    if (removed !== undefined) {
      audit({ event: 'actor-done', id: removed.id, actor, result: removed.result });
      if (removed.result === 'lost') {
        const fix = `send the message again with its file: machine distribute --actor ${actor} --attach <file> -- ${removed.command as string}`;
        settle(removed.id, { state: 'failed', code: 'attachment-lost', reason: removed.reason as string, fix });
      } else {
        const skipped = removed.result === 'skipped';
        const reason = skipped ? 'skipped by the operator on this machine' : removed.reason;
        const kind = removed.result === 'refused' ? 'refused' : removed.result === 'applied' ? undefined : 'ignored';
        const code = removed.result === 'applied' ? 'ok' : removed.result;
        settle(removed.id, { state: 'done', code, ...(kind === undefined ? {} : { kind }), ...(reason === undefined ? {} : { reason }) });
      }
      deps.onRemoved?.();
    }
    const head = state.items[0];
    const block = state.head.block;
    const unavailable = state.head.phase === 'unavailable';
    if (head !== undefined && (block !== undefined || unavailable)) {
      const reason = block !== undefined ? `actor "${actor}" is blocked on ${head.id} (${block.code}): ${block.reason}` : `actor "${actor}" is unavailable for ${head.id}: ${state.head.unavailableReason ?? 'the actor gave no reason'}`;
      // the messages behind the head wait for the same cause: their callers are told too
      for (const item of state.items) {
        settle(item.id, { state: 'blocked', code: 'actor-blocked', reason, blockedOn: head.id, ...(unavailable ? { unavailable: true } : {}) });
      }
    }
  };

  return new ActorHost({
    configDir: deps.configDir,
    definition: (actor) => readActors(deps.configDir).find((a) => a.name === actor)?.command,
    settings: (actor) => readActorSettings(deps.configDir)(actor),
    log: deps.log,
    onStep,
    gate: (actor, message, attempts) => {
      const policy = deps.policy();
      if (policy === undefined) {
        return { ok: false, code: 'not-allowed', reason: noPolicyMessage(deps.policyMode() === 'local' ? 'local' : 'admin', deps.self.name) };
      }
      try {
        if (!readActors(deps.configDir).some((a) => a.name === actor)) {
          return { ok: false, code: 'actor-undefined', reason: `actor "${actor}" is not defined on ${deps.self.name}. Fix: on ${deps.self.name}, machine actor set ${actor} -- <program> <args>` };
        }
      } catch (e) {
        return { ok: false, code: 'actor-undefined', reason: getErrorMessage(e) };
      }
      // a redelivery was counted at the first delivery: the call limit does not apply to it again
      const judged = judge(deps, policy, actor, message, attempts === 0 ? (key) => deps.usage.count(key) : () => 0);
      if (!judged.allowed) {
        // a not-listed refusal already ends with the fix
        const fix = batchAllowFix(deps.self.name);
        const cause = judged.refusal.message;
        return { ok: false, code: 'not-allowed', reason: cause.includes(fix) ? cause : `${cause}. Fix: ${fix}` };
      }
      const input = inputRefusal(judged.decision.entry, message.stdin === undefined ? undefined : Buffer.from(message.stdin, 'utf8'), undefined);
      if (input !== undefined) {
        return { ok: false, code: 'not-allowed', reason: `${input.message}. Fix: sign the entry with the stdin rule this message needs, or skip it` };
      }
      if (!message.attachments?.length) {
        return { ok: true };
      }
      return deps.files?.gate(actor, message) ?? { ok: false, code: 'attachments', reason: `this daemon has no attachment store for message ${message.id}. Fix: machine cli update, or drop the message: machine distribute skip ${actor} ${message.id}` };
    },
    accept: (actor, message) => {
      const policy = deps.policy() as PolicyBody;
      const judged = judge(deps, policy, actor, message, (key) => deps.usage.count(key));
      if (!judged.allowed) {
        throw new Error(judged.refusal.message);
      }
      audit({ event: 'accepted', source: message.author, id: message.id, shell: judged.shell, command: message.command, actor, via: 'ordered-log', index: message.index });
      deps.usage.record(judged.decision.entryKey);
    },
  });
}
