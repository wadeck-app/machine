import { join } from 'node:path';
import type { Json } from '@wadeck-app/machine-core';
import { withFileLock } from './fsutil.js';
import { FileAuditLog } from './stores.js';

// The audit lines of an admin key copy that a COMMAND produces (decision 177, section 5): sent (on the sender), accepted and rejected (on the receiver). The arrival
// line `admin-key-copy-received` is written by the document applier. The audit log belongs to the daemon (it keeps the chain head in memory), so a command sends
// the line to it (`adminKeyCopyAudit`) or, with no daemon, appends it under a lock, like adminFailureAudit.ts. Each event has a fixed list of fields: ids, a uuid,
// a key id and a boolean. No file, hint, passphrase or free text can be put in a line (hard rule 8).

export type KeyCopyAuditAnswer = { ok: true } | { ok: false; message: string };

const ID = /^[A-Za-z0-9_-]{22}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const KEY_ID = /^[A-Za-z0-9_-]{1,64}$/;

const SHAPES: Record<string, Record<string, (v: unknown) => boolean>> = {
  'admin-key-copy-sent': { id: (v) => typeof v === 'string' && ID.test(v), to: (v) => typeof v === 'string' && UUID.test(v), adminKeyId: (v) => typeof v === 'string' && KEY_ID.test(v) },
  'admin-key-copy-accepted': { id: (v) => typeof v === 'string' && ID.test(v), adminKeyId: (v) => typeof v === 'string' && KEY_ID.test(v), tested: (v) => typeof v === 'boolean' },
  'admin-key-copy-rejected': { id: (v) => typeof v === 'string' && ID.test(v), adminKeyId: (v) => typeof v === 'string' && KEY_ID.test(v) },
};

export interface KeyCopyAuditor {
  /** Validates and writes one line. Never throws: the answer says whether the line was written. */
  record(payload: unknown): KeyCopyAuditAnswer;
}

export function createKeyCopyAuditor(deps: { configDir: string; now: () => number; write?: (entry: Record<string, Json>) => void }): KeyCopyAuditor {
  const write = (entry: Record<string, Json>): void => {
    if (deps.write !== undefined) {
      deps.write(entry);
      return;
    }
    const file = join(deps.configDir, 'audit.log');
    withFileLock(file, () => new FileAuditLog(file).write(entry));
  };
  return {
    record(payload) {
      if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
        return { ok: false, message: 'the audit line of an admin key copy must be an object: it was NOT recorded' };
      }
      const fields = payload as Record<string, unknown>;
      const shape = typeof fields.event === 'string' ? SHAPES[fields.event] : undefined;
      if (shape === undefined) {
        return { ok: false, message: `unknown audit event ${JSON.stringify(String(fields.event).slice(0, 40))} for an admin key copy: it was NOT recorded` };
      }
      for (const key of Object.keys(fields)) {
        if (key !== 'event' && shape[key] === undefined) {
          return { ok: false, message: `the audit line ${fields.event as string} has no field "${key}": nothing but ids, a key id and a result can be recorded. It was NOT recorded` };
        }
      }
      for (const [key, valid] of Object.entries(shape)) {
        if (!valid(fields[key])) {
          return { ok: false, message: `the audit line ${fields.event as string} has a missing or malformed "${key}": it was NOT recorded` };
        }
      }
      try {
        write({ ts: new Date(deps.now() * 1000).toISOString(), ...(fields as Record<string, Json>) });
      } catch (e) {
        return { ok: false, message: `the audit log could not take the line: ${(e as Error).message}. The action was done but it was NOT recorded: fix the audit log of this machine (disk, permissions)` };
      }
      return { ok: true };
    },
  };
}
