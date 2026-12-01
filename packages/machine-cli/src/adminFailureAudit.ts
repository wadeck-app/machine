import { join } from 'node:path';
import { adminActionFailedEntry, parseAdminActionFailed, type AdminAction, type Json } from '@wadeck-app/machine-core';
import { withFileLock } from './fsutil.js';
import { FileAuditLog } from './stores.js';

// The audit line of a FAILED admin action (decision 125, threat-model.md "Failed admin actions"). The audit log belongs to the daemon of the machine where the admin acts:
// it keeps the chain head in memory, so inside a running daemon the line goes through the daemon's own writer (`write`); with no daemon (the CLI runs the command in-process) it
// is a locked append to a chain verified first, like the wake audit. Nothing here ever receives a passphrase, a key or a signed document: the report has no field for them.

/** What the page may write per minute: a flood guard, not a quota (a person produces a failure a few times a minute at most). The CLI is not limited. */
export const ADMIN_FAILURE_PAGE_LIMIT_PER_MINUTE = 20;

export type RecordAnswer = { ok: true } | { ok: false; reason: 'bad-payload' | 'rate-limited' | 'audit-unavailable'; message: string };

export interface AdminFailureRecorder {
  /** A report from the page or the CLI: validated, rate limited (page), written. Never throws. */
  record(payload: unknown): RecordAnswer;
  /**
   * An answer of a delivery command (`machines`: one entry per machine told): one line per machine that did NOT store the documents. Returns a sentence when a line
   * could not be written (the caller puts it in its answer: never silent), else undefined.
   */
  deliveries(action: AdminAction, answer: unknown): string | undefined;
}

export interface RecorderDeps {
  configDir: string;
  /** Epoch seconds. */
  now: () => number;
  /** The writer of the daemon's audit log. Absent: an append to `<configDir>/audit.log` under a lock. */
  write?: (entry: Record<string, Json>) => void;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function createAdminFailureRecorder(deps: RecorderDeps): AdminFailureRecorder {
  const write = (entry: Record<string, Json>): void => {
    if (deps.write !== undefined) {
      deps.write(entry);
      return;
    }
    const file = join(deps.configDir, 'audit.log');
    withFileLock(file, () => new FileAuditLog(file).write(entry));
  };
  const unavailable = (e: unknown): RecordAnswer => ({ ok: false, reason: 'audit-unavailable', message: `the audit log could not take the line: ${(e as Error).message}. The failure was NOT recorded: fix the audit log of this machine (disk, permissions), then repeat the action if you need the trace` });

  let windowStart = 0;
  let inWindow = 0;
  let dropped = 0;

  return {
    record(payload) {
      const parsed = parseAdminActionFailed(payload, { via: ['page', 'cli'] });
      if (!parsed.ok) {
        return { ok: false, reason: 'bad-payload', message: parsed.message };
      }
      const now = deps.now();
      let droppedBefore: number | undefined;
      if (parsed.value.via === 'page') {
        if (now - windowStart >= 60) {
          windowStart = now;
          inWindow = 0;
        }
        if (inWindow >= ADMIN_FAILURE_PAGE_LIMIT_PER_MINUTE) {
          dropped += 1;
          return { ok: false, reason: 'rate-limited', message: `the page already reported ${ADMIN_FAILURE_PAGE_LIMIT_PER_MINUTE} failed actions in the last minute: this one was not recorded (the next line says how many were dropped). Wait a minute, or read what failed in the dialog` };
        }
        inWindow += 1;
        if (dropped > 0) {
          droppedBefore = dropped;
        }
      }
      try {
        write(adminActionFailedEntry(parsed.value, new Date(now * 1000).toISOString(), droppedBefore === undefined ? {} : { droppedBefore }));
      } catch (e) {
        return unavailable(e);
      }
      if (droppedBefore !== undefined) {
        dropped = 0;
      }
      return { ok: true };
    },

    deliveries(action, answer) {
      if (!isObject(answer) || answer['ok'] !== true || !Array.isArray(answer['machines'])) {
        return undefined;
      }
      const problems: string[] = [];
      for (const machine of answer['machines']) {
        if (!isObject(machine) || machine['state'] !== 'failed') {
          continue;
        }
        const reason = typeof machine['reason'] === 'string' ? machine['reason'] : 'documents not stored';
        const cause = typeof machine['cause'] === 'string' && machine['cause'] !== '' ? `: ${machine['cause']}` : '';
        const parsed = parseAdminActionFailed(
          { action, via: 'daemon', stage: 'send', reason: typeof machine['code'] === 'string' ? machine['code'] : 'not-stored', message: `${reason}${cause}`, target: { ...(typeof machine['uuid'] === 'string' ? { uuid: machine['uuid'] } : {}), ...(typeof machine['name'] === 'string' ? { name: machine['name'] } : {}) } },
          { via: ['daemon'] },
        );
        if (!parsed.ok) {
          problems.push(parsed.message);
          continue;
        }
        try {
          write(adminActionFailedEntry(parsed.value, new Date(deps.now() * 1000).toISOString()));
        } catch (e) {
          problems.push((e as Error).message);
        }
      }
      return problems.length === 0 ? undefined : `the failed delivery could not be recorded in the audit log: ${problems[0]}`;
    },
  };
}
