import { createHash } from 'node:crypto';
import { compareWrites, planWriteOp, policyOpDigest, policyOpWrites, verifyPolicyOp, type FoldWrite, type PolicyMode, type SignedPolicyOp } from '@wadeck-app/machine-core';
import type { StoreEnv, StoreFs } from '@wadeck-app/machine-core';
import type { DeferredReason } from './deferredError.js';
import { commitWrites, mergeWrites, readWriteStore, type WriteCodec, type WriteOutcomeKind, type WriteStoreCaps, type WriteStoreCtx, type WriteStoreLine } from './writeStore.js';

// MACH-239 steps 1 and 3: the admission of ONE format 2 op (allow writes) through the convergent fold and the per-key store (writeStore.ts), with typed outcomes,
// and the status of an op id that `op-status` reports. The pure verdicts on the document come from machine-core `planWriteOp`; this file adds what needs the store:
// duplicate, id-conflict, shadowed (lost to a later write), store-full, an unreadable store, and a state that cannot be composed.
//
// A stored write keeps the SIGNED op it comes from (`{ op, index }`): the loader re-verifies the signature of every write (hard rule 4: a write is in force only with a
// valid signature, and a store edited by hand verifies nothing). The write itself is derived from the op, so the store never holds a field that was not signed.

/** One write of a signed op: the op, the position of the item, and the write the item stands for. */
export interface OpWrite {
  op: SignedPolicyOp;
  index: number;
  write: FoldWrite;
}

export interface OpWriteIdentity {
  adminPublicKey: string;
  targetUuid: string;
}

// @formatter:off
export function opWriteCodec(who: OpWriteIdentity): WriteCodec<OpWrite> {
  return {
    keyOf: (w) => w.write.key,
    kindOf: (w) => w.write.kind,
    atOf: (w) => w.write.at,
    beats: (a, b) => compareWrites(a.write, b.write) > 0,
    encode: (w) => ({ op: w.op, index: w.index }),
    decode: (raw) => {
      const r = raw as { op?: unknown; index?: unknown } | null;
      if (typeof r !== 'object' || r === null || !Number.isSafeInteger(r.index)) {
        throw new Error('not a write (no op and item index)');
      }
      const verified = verifyPolicyOp(r.op, { adminPublicKey: who.adminPublicKey, targetUuid: who.targetUuid, acceptWrites: true });
      if (!verified.ok) {
        throw new Error(`its op does not verify (${verified.reason}): ${verified.message}`);
      }
      const write = policyOpWrites(verified.body)[r.index as number];
      if (write === undefined) {
        throw new Error(`the op has no item ${String(r.index)}`);
      }
      return { op: r.op as SignedPolicyOp, index: r.index as number, write };
    },
  };
}
// @formatter:on

export const WRITE_OPS_STATUS_NAME = 'write-ops-status.json';
export const WRITE_OPS_STATUS_ROWS = 512;

export interface WriteAdmitCtx extends OpWriteIdentity {
  fs: StoreFs;
  env: StoreEnv;
  /** The configuration directory: the write store and the status rows live there. */
  dir: string;
  /** Epoch seconds. */
  now: number;
  mode?: PolicyMode;
  caps?: WriteStoreCaps;
  /** True when the legacy base policy still lists the key: its tombstone then outlives the retention (spec 6). */
  baseHolds?: (key: string) => boolean;
  /**
   * Called with the winning writes the commit WOULD leave: a problem here (the folded deny list over its cap, a state that does not assert) defers the op and writes
   * nothing, as `admitOp` does for restrictions (an unloadable state is never written).
   */
  check?: (writes: readonly FoldWrite[]) => { reason: Extract<DeferredReason, 'deny-list-full' | 'fold-invalid'>; message: string } | undefined;
}

export interface ItemOutcome {
  index: number;
  outcome: WriteOutcomeKind;
}

export type WriteOpAdmission =
  | { status: 'admitted'; ack: true; message: string; /** Absent when every item lost and nothing was written. */ gen?: number; items: ItemOutcome[]; warnings: string[] }
  | { status: 'duplicate'; ack: true; message: string; warnings: string[] }
  | { status: 'refused'; ack: true; reason: string; message: string; warnings: string[] }
  | { status: 'deferred'; ack: false; reason: DeferredReason; message: string; warnings: string[] };

const storeCtx = (c: WriteAdmitCtx): WriteStoreCtx<OpWrite> => ({ fs: c.fs, env: c.env, dir: c.dir, codec: opWriteCodec(c), now: c.now, ...(c.caps === undefined ? {} : { caps: c.caps }) });

/** The winning writes in force (verified at load). Writes nothing. */
export function readWriteOps(c: WriteAdmitCtx): WriteStoreLine<OpWrite> {
  return readWriteStore(storeCtx(c));
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Status rows: display only (what `op-status` reports), never an authority. One small file, replaced atomically.

type RowOutcome = 'admitted' | 'refused' | 'deferred';
interface StatusRow {
  id: string;
  digest: string;
  outcome: RowOutcome;
  reason?: string;
  time: number;
  /** 12 hex characters of sha256 of each key the op wrote (no command text in a status). */
  keys: string[];
}

const keyHash = (key: string): string => createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 12);

export function readWriteOpRows(c: Pick<WriteAdmitCtx, 'fs' | 'dir'>): StatusRow[] {
  const file = c.fs.join(c.dir, WRITE_OPS_STATUS_NAME);
  let text: string;
  try {
    text = c.fs.readFile(file);
  } catch (e) {
    if ((e as { code?: string }).code === 'ENOENT') {
      return [];
    }
    throw new Error(`${file} cannot be read (${(e as Error).message}): check its permissions; it only holds the status shown for the allows, delete it to start again`);
  }
  try {
    const raw = JSON.parse(text) as { v?: unknown; rows?: unknown };
    if (raw.v !== 1 || !Array.isArray(raw.rows)) {
      throw new Error('unexpected shape');
    }
    return raw.rows as StatusRow[];
  } catch (e) {
    throw new Error(`${file} is not a valid status file (${(e as Error).message}): it only holds the status shown for the allows; delete it to start again (the allows themselves are in the write store)`);
  }
}

function recordRow(c: WriteAdmitCtx, row: StatusRow, warnings: string[]): void {
  try {
    const rows = readWriteOpRows(c);
    const held = rows.find((r) => r.id === row.id);
    if (held !== undefined && held.digest === row.digest && held.outcome === row.outcome && held.reason === row.reason) {
      return;
    }
    const next = [...rows.filter((r) => r.id !== row.id), row].slice(-WRITE_OPS_STATUS_ROWS);
    c.fs.mkdirp(c.dir);
    c.fs.writeFileAtomic(c.fs.join(c.dir, WRITE_OPS_STATUS_NAME), `${JSON.stringify({ v: 1, rows: next })}\n`);
  } catch (e) {
    warnings.push(`[warn] the status of op ${row.id} could not be recorded (${(e as Error).message}): the op itself is handled; \`op-status\` may say unknown`);
  }
}

/** What `op-status` says of an op id: admitted (one of its writes is in force), shadowed (every write lost to a later one), refused:<reason>, deferred:<reason>; undefined when unknown. */
export function writeOpState(c: WriteAdmitCtx, id: string): string | undefined {
  return writeOpStates(c).get(id);
}

/** The state of every op id with a status row, from ONE read of the rows and of the store (every write is re-verified once). */
export function writeOpStates(c: WriteAdmitCtx): Map<string, string> {
  const states = new Map<string, string>();
  const rows = readWriteOpRows(c);
  if (rows.length === 0) {
    return states;
  }
  const line = rows.some((r) => r.outcome === 'admitted') ? readWriteOps(c) : undefined;
  for (const row of rows) {
    if (row.outcome === 'refused') {
      states.set(row.id, `refused:${row.reason ?? 'unknown'}`);
    } else if (row.outcome === 'deferred') {
      states.set(row.id, `deferred:${row.reason ?? 'unknown'}`);
    } else if (line !== undefined && line.kind !== 'refused') {
      states.set(row.id, line.state.writes.some((w) => w.write.wid === row.id && row.keys.includes(keyHash(w.write.key))) ? 'admitted' : 'shadowed');
    }
  }
  return states;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Admission

export function admitWriteOp(c: WriteAdmitCtx, signed: unknown): WriteOpAdmission {
  const warnings: string[] = [];
  const plan = planWriteOp(signed, { adminPublicKey: c.adminPublicKey, targetUuid: c.targetUuid, now: c.now, ...(c.mode === undefined ? {} : { mode: c.mode }) });
  const op = signed as SignedPolicyOp;
  const rowOf = (outcome: RowOutcome, reason: string | undefined, keys: string[]): StatusRow => ({ id: op.body.id, digest: policyOpDigest(op), outcome, ...(reason === undefined ? {} : { reason }), time: c.now, keys });

  if (!plan.ok) {
    // Past the signature the id is the admin's and may be recorded; an acknowledged duplicate never turns into a refusal (identity before the window).
    if (plan.id !== undefined) {
      const rows = readWriteOpRows(c);
      const held = rows.find((r) => r.id === plan.id);
      if (held !== undefined && held.digest === policyOpDigest(op) && held.outcome === 'admitted') {
        return { status: 'duplicate', ack: true, message: `op ${plan.id} is already admitted`, warnings };
      }
      recordRow(c, rowOf('refused', plan.reason, []), warnings);
    }
    return { status: 'refused', ack: true, reason: plan.reason, message: plan.message, warnings };
  }

  const { body, writes } = plan;
  const digest = policyOpDigest(op);
  const idConflict = (): WriteOpAdmission => ({
    status: 'refused',
    ack: true,
    reason: 'id-conflict',
    message: `policy-op: id ${body.id} is already used by another op on this machine: ids are never reused; sign the change again (a new op gets a new id)`,
    warnings,
  });
  const rows = readWriteOpRows(c);
  const known = rows.find((r) => r.id === body.id);
  if (known !== undefined && known.digest !== digest) {
    return idConflict();
  }
  if (known?.outcome === 'admitted') {
    return { status: 'duplicate', ack: true, message: `op ${body.id} is already admitted`, warnings };
  }

  const sc = storeCtx(c);
  const line = readWriteStore(sc);
  if (line.kind === 'refused') {
    recordRow(c, rowOf('deferred', line.code, []), warnings);
    return { status: 'deferred', ack: false, reason: line.code, message: line.message, warnings };
  }
  if (line.state.writes.some((w) => w.write.wid === body.id && policyOpDigest(w.op) !== digest)) {
    return idConflict();
  }
  warnings.push(...line.warnings);

  const incoming: OpWrite[] = writes.map((write, index) => ({ op, index, write }));
  const keys = incoming.map((w) => keyHash(w.write.key));
  const keepTombstone = c.baseHolds === undefined ? undefined : (w: OpWrite): boolean => (c.baseHolds as (k: string) => boolean)(w.write.key);
  if (c.check !== undefined) {
    const held = new Map(line.state.writes.map((w) => [w.write.key, w] as const));
    const merged = mergeWrites(held, incoming, c.now, sc.codec, { ...(keepTombstone === undefined ? {} : { keepTombstone }) });
    const problem = c.check([...merged.writes.values()].map((w) => w.write));
    if (problem !== undefined) {
      recordRow(c, rowOf('deferred', problem.reason, keys), warnings);
      return { status: 'deferred', ack: false, reason: problem.reason, message: problem.message, warnings };
    }
  }
  const commit = commitWrites(sc, incoming, keepTombstone === undefined ? {} : { keepTombstone });
  if (commit.status === 'refused') {
    const reason: DeferredReason = commit.code;
    recordRow(c, rowOf('deferred', reason, keys), warnings);
    return { status: 'deferred', ack: false, reason, message: commit.message, warnings };
  }
  warnings.push(...commit.warnings);
  const items: ItemOutcome[] = commit.outcomes.map((o, index) => ({ index, outcome: o.outcome }));
  if (items.every((i) => i.outcome === 'duplicate')) {
    recordRow(c, rowOf('admitted', undefined, keys), warnings);
    return { status: 'duplicate', ack: true, message: `op ${body.id} is already admitted`, warnings };
  }
  recordRow(c, rowOf('admitted', undefined, keys), warnings);
  const lost = items.filter((i) => i.outcome === 'lost' || i.outcome === 'older-than-horizon').length;
  return {
    status: 'admitted',
    ack: true,
    message: lost === 0 ? `op ${body.id} admitted` : `op ${body.id} admitted: ${lost} of ${items.length} item(s) lost to a later write on the same command (shadowed)`,
    ...(commit.status === 'committed' ? { gen: commit.gen } : {}),
    items,
    warnings,
  };
}
