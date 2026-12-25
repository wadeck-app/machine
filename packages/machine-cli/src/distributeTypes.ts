// The interface of the ordered log service as the `distribute` CLI and the demo applier use it. Same shapes as packages/machine-cli/src/log/logService.ts
// (written by the log service agent). Once that file exists, replace this file by `export type { ... } from './log/logService.js'`: nothing else changes.

export type { AppliedCommand, LogApplier, LogResult, LogService } from './log/logService.js';
import type { LogResult } from './log/logService.js';

/** What the CLI needs of the daemon (logClient.ts in production, a fake in tests). */
export interface DistributePort {
  daemonRunning(configDir: string): boolean;
  submit(configDir: string, cmd: { topic: string; args: unknown }): Promise<{ id: string }>;
  result(configDir: string, id: string): Promise<LogResult>;
  sleep(ms: number): Promise<void>;
  nowMs(): number;
}
