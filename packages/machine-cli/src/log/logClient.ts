import { createDaemonClient } from '@wadeck-app/singleton-daemon-kit';
import type { BlobStatusAnswer } from '../blobs/blobSubmit.js';
import type { ActorAnswer } from './actorDaemon.js';
import type { ActorStatus } from './actorHost.js';
import type { DistributeReleaseAnswer, DistributeSubmitAnswer, DistributeWatchAnswer } from './distributeCommands.js';
import { DISTRIBUTE_PROTOCOL } from './distributeProtocol.js';
import type { LogResult, LogStatus } from './logService.js';
import type { DivergentSince } from './logStores.js';
import type { LogAcknowledgeAnswer, LogResultAnswer, LogStatusAnswer, LogSubmitAnswer } from './logWiring.js';

// How the CLI process talks to the RUNNING daemon: the daemon-kit client every other verb uses (loopback HTTP, bearer token from <configDir>/health_token,
// the daemon registers the commands `logSubmit` and `logResult`). The log lives in the daemon (it votes and applies), so there is no in-process fallback:
// without a daemon the call fails loudly with the fix.

type Client = { send(command: string, payload?: unknown, opts?: { timeoutMs: number }): Promise<unknown> };

async function call<T extends { ok: boolean }>(configDir: string, command: string, payload: unknown, opts?: { timeoutMs: number }): Promise<T> {
  // no local fallback commands: the log exists only inside the daemon
  const client = createDaemonClient({ configDir, commands: {} }) as unknown as Client;
  try {
    return (await client.send(command, payload, opts)) as T;
  } catch (e) {
    const message = (e as Error).message;
    if (/not running/i.test(message)) {
      throw new Error(`the daemon of this machine is not running, and the ordered log lives in it: start it (\`machine startup enable\`, or \`orch restart-job machine\`), then run the command again. (${message})`);
    }
    if (/Unknown command/i.test(message)) {
      throw new Error(`the daemon of this machine is older than this CLI and does not know "${command}": run \`machine cli update\`, then restart the daemon. (${message})`);
    }
    throw new Error(`cannot reach the daemon of this machine (${message}): check \`machine status\``);
  }
}

/** Queues a command in the log of this machine's daemon. Returns the proposalId when the proposal is started. */
export async function submitViaDaemon(configDir: string, cmd: { topic: string; args: unknown }): Promise<{ id: string }> {
  const answer = await call<LogSubmitAnswer>(configDir, 'logSubmit', cmd);
  if (!answer.ok) {
    throw new Error(answer.message);
  }
  return { id: answer.id };
}

/** The queues of the actors of this machine, after `retry` or `skip` when one is given. */
export async function actorViaDaemon(configDir: string, command: 'actorStatus' | 'actorRetry' | 'actorSkip', payload?: { actor: string; id: string }): Promise<ActorStatus[]> {
  const answer = await call<ActorAnswer>(configDir, command, payload);
  if (!answer.ok) {
    throw new Error(answer.message);
  }
  return answer.actors;
}

/** The submit of the awaited call: a refusal is the answer, with its cause and fix. */
export async function distributeSubmitViaDaemon(configDir: string, cmd: { text: string; stdin?: string; actor?: string; attachments?: Array<{ path: string; name?: string }> }): Promise<DistributeSubmitAnswer> {
  return call<DistributeSubmitAnswer>(configDir, 'distributeSubmit', { protocol: DISTRIBUTE_PROTOCOL, ...cmd });
}

/** The attachment store of the daemon. An older daemon does not know the command: the call fails with the update fix, so nothing is submitted without its files. */
export async function blobStatusViaDaemon(configDir: string): Promise<Extract<BlobStatusAnswer, { ok: true }>> {
  const answer = await call<BlobStatusAnswer>(configDir, 'blobStatus', { protocol: DISTRIBUTE_PROTOCOL });
  if (!answer.ok) {
    throw new Error(`${answer.message}. ${answer.fix}`);
  }
  return answer;
}

/** Held by the daemon until the call changes: no request timeout (timeoutMs 0), a daemon that dies closes the socket. */
export async function distributeWatchViaDaemon(configDir: string, id: string, revision: number, watcher: string): Promise<DistributeWatchAnswer> {
  return call<DistributeWatchAnswer>(configDir, 'distributeWatch', { protocol: DISTRIBUTE_PROTOCOL, id, revision, watcher }, { timeoutMs: 0 });
}

export async function distributeReleaseViaDaemon(configDir: string, watcher: string): Promise<void> {
  const answer = await call<DistributeReleaseAnswer>(configDir, 'distributeRelease', { protocol: DISTRIBUTE_PROTOCOL, watcher });
  if (!answer.ok) {
    throw new Error(`${answer.message}. ${answer.fix}`);
  }
}

/** done when decided AND applied on this machine; pending with the reason; failed with the cause and the fix. */
export async function resultViaDaemon(configDir: string, id: string): Promise<LogResult> {
  const answer = await call<LogResultAnswer>(configDir, 'logResult', { id });
  if (!answer.ok) {
    throw new Error(answer.message);
  }
  return answer.result;
}

/** How far the apply is behind the decided log on this machine, and its divergent marker. */
export async function statusViaDaemon(configDir: string): Promise<LogStatus> {
  const answer = await call<LogStatusAnswer>(configDir, 'logStatus', undefined);
  if (!answer.ok) {
    throw new Error(answer.message);
  }
  return answer.status;
}

/** Clears the divergent marker (audited by the daemon). Returns what was cleared, undefined when there was none. */
export async function acknowledgeViaDaemon(configDir: string): Promise<DivergentSince | undefined> {
  const answer = await call<LogAcknowledgeAnswer>(configDir, 'logAcknowledge', undefined);
  if (!answer.ok) {
    throw new Error(answer.message);
  }
  return answer.cleared;
}
