import { join } from 'node:path';
import { buildAllowSetResolve, decideAllowSetResolve, openSetViews, parseAllowSetResolve, REQUESTS_LIST_MAX_SETS, shortDigest, type AllowSetResolveAck, type AllowSetView, type Json } from '@wadeck-app/machine-core';
import { transactAllowSets } from './allowSetsStore.js';
import { withFileLock } from './fsutil.js';
import { readMachine } from './identity.js';
import { loadNetwork } from './network.js';
import { FileAuditLog } from './stores.js';

// The sets held by THIS machine, for the owner who sits on it (allow-set-request.md, slice 2): `machine admin allow-set <this machine> ...` reads them and resolves them
// here, without a network exchange. Same decision function as the `allow-set-resolve` frame of the peer service; the audit line is written first, through the writer of the
// daemon when it runs (it owns the chain head), else by a locked append. Restricting only: the policy is read, never written.

export type LocalSetsAnswer =
  | { ok: true; op: 'open'; sets: AllowSetView[]; total: number }
  | { ok: true; op: 'resolve'; ack: AllowSetResolveAck; /** The line that records the end of a denied set could not be written (the line of the resolve itself was). */ auditWarning?: string }
  | { ok: false; reason: string; message: string };

const fail = (reason: string, message: string): LocalSetsAnswer => ({ ok: false, reason, message });

export function allowSetLocalCommand(configDir: string, payload: unknown, now: number, write?: (entry: Record<string, Json>) => void): LocalSetsAnswer {
  const p = typeof payload === 'object' && payload !== null ? (payload as { op?: unknown; id?: unknown; declined?: unknown; deny?: unknown; reason?: unknown }) : {};
  const ctx = { policy: loadNetwork(configDir, now).policy, peer: '', now, usage: () => 0 };
  if (p.op === 'open') {
    try {
      const { views, total } = openSetViews(transactAllowSets(configDir, (data) => ({ data, changed: false, result: data })), ctx, REQUESTS_LIST_MAX_SETS);
      return { ok: true, op: 'open', sets: views, total };
    } catch (e) {
      return fail('unavailable', (e as Error).message);
    }
  }
  if (p.op !== 'resolve') {
    return fail('bad-payload', 'expected {"op": "open"} or {"op": "resolve", "id": "<set id>", "declined": [..], "deny": true, "reason": ".."}');
  }
  const frame = buildAllowSetResolve({ id: String(p.id), ...(Array.isArray(p.declined) ? { declined: p.declined as number[] } : {}), deny: p.deny === true, ...(typeof p.reason === 'string' ? { reason: p.reason } : {}) });
  const parsed = parseAllowSetResolve(frame);
  if (!parsed.ok) {
    return fail('bad-resolve', parsed.message);
  }
  const { resolve } = parsed;
  const self = readMachine(configDir);
  const file = join(configDir, 'audit.log');
  const record = (entry: Record<string, Json>): void => {
    const line = { ts: new Date(now * 1000).toISOString(), ...entry };
    if (write !== undefined) {
      write(line);
    } else {
      withFileLock(file, () => new FileAuditLog(file).write(line));
    }
  };
  let auditError: Error | undefined;
  try {
    const answer = transactAllowSets(configDir, (data): { data: typeof data; changed: boolean; result: LocalSetsAnswer } => {
      const d = decideAllowSetResolve({ data, setId: resolve.id, declined: resolve.declined, deny: resolve.deny, ...(resolve.reason !== undefined ? { reason: resolve.reason } : {}), ctx });
      if (d.kind === 'refused') {
        return { data: d.data, changed: d.changed, result: fail(d.reason, d.message) };
      }
      if (d.changed) {
        try {
          // Audited first: a resolve nobody can trace is not applied. Ids, names and counts only: never the text of an entry.
          record({ event: 'allow-set-resolved', source: self.uuid, by: self.uuid, byName: self.name, setId: d.set.id, digest: shortDigest(d.set.digest), declined: d.set.declined ?? [], deny: resolve.deny, outcome: d.ack.state, ...(resolve.reason !== undefined ? { note: resolve.reason } : {}) });
        } catch (e) {
          auditError = e as Error;
          throw e;
        }
      }
      return { data: d.data, changed: d.changed, result: { ok: true, op: 'resolve', ack: d.ack } };
    });
    if (answer.ok && answer.op === 'resolve' && resolve.deny) {
      try {
        record({ event: 'allow-set-ended', source: self.uuid, setId: answer.ack.id, outcome: 'denied', by: self.uuid, ...(resolve.reason !== undefined ? { note: resolve.reason } : {}) });
      } catch (e) {
        return { ...answer, auditWarning: `the set was denied and the resolve is in the audit log, but the line that records its end could not be written (${(e as Error).message})` };
      }
    }
    return answer;
  } catch (e) {
    if (auditError !== undefined) {
      return fail('audit-unavailable', `this machine cannot write its audit log (${auditError.message}), so it does not record who resolves: nothing was changed. Fix the disk or permissions of its audit log`);
    }
    return fail('unavailable', (e as Error).message);
  }
}
