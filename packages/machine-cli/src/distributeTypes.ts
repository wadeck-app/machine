// The interface of the ordered log service as the `distribute` CLI and the demo applier use it. Same shapes as packages/machine-cli/src/log/logService.ts
// (written by the log service agent). Once that file exists, replace this file by `export type { ... } from './log/logService.js'`: nothing else changes.

export type { AppliedCommand, LogApplier, LogResult, LogService, LogStatus } from './log/logService.js';
import type { DistributePrediction } from '@wadeck-app/machine-core';
import type { BlobStatusAnswer } from './blobs/blobSubmit.js';
import type { ActorStatus } from './log/actorHost.js';
import type { DistributeSubmitAnswer, DistributeWatchAnswer } from './log/distributeCommands.js';
import type { LogResult, LogStatus } from './log/logService.js';
import type { DivergentSince } from './log/logStores.js';

/** What the CLI needs of the daemon (logClient.ts in production, a fake in tests). */
export interface DistributePort {
  daemonRunning(configDir: string): boolean;
  /** `distributeSubmit`: the alias command text and its body, replicated on the topic `cmd`. */
  submit(configDir: string, cmd: { text: string; stdin?: string; actor?: string; attachments?: Array<{ path: string }> }): Promise<DistributeSubmitAnswer>;
  /** The attachment store of the daemon; throws with the update fix when the daemon has none. */
  blobStatus(configDir: string): Promise<Extract<BlobStatusAnswer, { ok: true }>>;
  /** The queues of the actors of this machine; `operate` first retries or skips the head of one. */
  actors(configDir: string, operate?: { kind: 'retry' | 'skip'; actor: string; id: string }): Promise<ActorStatus[]>;
  /** `distributeWatch`: held by the daemon until the call is past `revision`, or `watcher` is released. */
  watch(configDir: string, id: string, revision: number, watcher: string): Promise<DistributeWatchAnswer>;
  release(configDir: string, watcher: string): Promise<void>;
  result(configDir: string, id: string): Promise<LogResult>;
  status(configDir: string): Promise<LogStatus>;
  /** Clears the divergent marker of the daemon (it writes the audit line); returns what was cleared, undefined when there was none. */
  acknowledge(configDir: string): Promise<DivergentSince | undefined>;
  /** Runs `run` once after `ms` (the bound of the wait); returns the cancel function. */
  after(ms: number, run: () => void): () => void;
  /** D-LOG-14: would every other machine allow this command, from the views they sent (no network)? Throws, naming the file, when the views cannot be read. */
  precheck(configDir: string, text: string, actor?: string): DistributePrediction;
}
