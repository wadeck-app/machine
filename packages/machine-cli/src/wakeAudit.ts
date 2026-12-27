import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Json } from '@wadeck-app/machine-core';
import { withFileLock } from './fsutil.js';
import { FileAuditLog, type AgeSweepResult } from './stores.js';

// Who woke what (decision 62): a hash-chained log on the CALLER, in a file of its own. It is NOT the audit.log of the daemon: that log keeps its
// chain head in the memory of the running daemon, so a second writer would break the chain and the daemon would refuse to reopen it. Same format
// and same verification (T-07). A packet sent is recorded as "sent", never as "woke": only the connection answering says more.

export const wakeAuditFile = (configDir: string): string => join(configDir, 'wake-audit.log');

export class WakeAuditError extends Error {}

/** Appends one entry (a locked append to a chain that is verified first). Throws a `WakeAuditError` when the log cannot take it: the caller must send no packet then. */
export function writeWakeAudit(configDir: string, entry: Record<string, Json>): void {
  const file = wakeAuditFile(configDir);
  try {
    withFileLock(file, () => new FileAuditLog(file).write(entry));
  } catch (e) {
    throw new WakeAuditError(`cannot write the wake audit log: ${(e as Error).message}. No packet was sent: a wake is never sent without its trace`);
  }
}

/**
 * Q-A3 / D-7-12: the same 90-day retention for `wake-audit.log`. The daemon holds no chain head of this file (its writers are fresh instances under
 * `<file>.lock`), so the sweep takes that lock and works on a fresh instance. Undefined when the log does not exist (nothing is created). Throws when the
 * lock cannot be taken or the log does not open; the caller says so (never silent).
 */
export function sweepWakeAudit(configDir: string, options: { nowMs: number; days?: number; allowUnusual?: boolean; onNotice?: (text: string) => void; unlink?: (path: string) => void }): AgeSweepResult | undefined {
  const file = wakeAuditFile(configDir);
  if (!existsSync(file)) {
    return undefined;
  }
  return withFileLock(file, () => {
    const log = new FileAuditLog(file, options.onNotice === undefined ? {} : { onNotice: options.onNotice });
    return log.pruneOlderThan({
      nowMs: options.nowMs,
      ...(options.days === undefined ? {} : { days: options.days }),
      ...(options.allowUnusual === undefined ? {} : { allowUnusual: options.allowUnusual }),
      ...(options.unlink === undefined ? {} : { unlink: options.unlink }),
    });
  });
}
