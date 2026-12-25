// The interface of the ordered log service as the `distribute` CLI and the demo applier use it. Same shapes as packages/machine-cli/src/log/logService.ts
// (written by the log service agent). Once that file exists, replace this file by `export type { ... } from './log/logService.js'`: nothing else changes.

export type { AppliedCommand, LogApplier, LogResult, LogService, LogStatus } from './log/logService.js';
import type { DistributePrediction } from '@wadeck-app/machine-core';
import type { LogResult, LogStatus } from './log/logService.js';
import type { DivergentSince } from './log/logStores.js';

/** What the CLI needs of the daemon (logClient.ts in production, a fake in tests). */
export interface DistributePort {
  daemonRunning(configDir: string): boolean;
  submit(configDir: string, cmd: { topic: string; args: unknown }): Promise<{ id: string }>;
  result(configDir: string, id: string): Promise<LogResult>;
  status(configDir: string): Promise<LogStatus>;
  /** Clears the divergent marker of the daemon (it writes the audit line); returns what was cleared, undefined when there was none. */
  acknowledge(configDir: string): Promise<DivergentSince | undefined>;
  sleep(ms: number): Promise<void>;
  nowMs(): number;
  /** D-LOG-14: would every other machine allow this command, from the views they sent (no network)? Throws, naming the file, when the views cannot be read. */
  precheck(configDir: string, text: string): DistributePrediction;
}
