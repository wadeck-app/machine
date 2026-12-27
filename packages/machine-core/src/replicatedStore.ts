// MACH-171 step 3 (distributed-mode.md 6.2 and 6.4). Pure replicated key store of the `task` namespace: one winner per key,
// ordered like the convergent policy fold (compareWrites). No I/O, no clock read (`now` is a parameter), inputs never mutated.
// Signature, origin registration and revocation are checked by the caller before the write gets here (as for FoldDoc).
// Status is DERIVED by the layer above (machine ignores task claims), never stored: a key `.../status` is refused.
import { RETENTION_SECONDS, SKEW_SECONDS, compareWrites } from './convergentFold.js';

export interface TaskWrite {
  /** `task/<tid>/spec`, `.../cancel`, `.../claim/<epoch>/<worker>`, `.../result/<epoch>`. */
  readonly key: string;
  readonly kind: 'put' | 'remove';
  /** Signed timestamp, seconds. */
  readonly at: number;
  /** Id of the write (unique per signer): `<origin>:<n>`. */
  readonly wid: string;
  /** Authenticated machine id of the signer. */
  readonly origin: string;
  readonly payload?: { readonly [k: string]: unknown };
}

export type TaskKey =
  | { readonly task: string; readonly part: 'spec' | 'cancel' }
  | { readonly task: string; readonly part: 'result'; readonly epoch: number; readonly worker: string }
  | { readonly task: string; readonly part: 'claim'; readonly epoch: number; readonly worker: string };

export const PAYLOAD_MAX_BYTES = 16 * 1024;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const EPOCH = /^[1-9][0-9]{0,8}$/;

export function parseTaskKey(key: string): TaskKey | undefined {
  const p = key.split('/');
  if (p[0] !== 'task' || p[1] === undefined || !ID.test(p[1])) {
    return undefined;
  }
  const task = p[1];
  if ((p[2] === 'spec' || p[2] === 'cancel') && p.length === 3) {
    return { task, part: p[2] };
  }
  if (p[2] === 'result' && p.length === 5 && EPOCH.test(p[3]!) && ID.test(p[4]!)) {
    return { task, part: 'result', epoch: Number(p[3]), worker: p[4]! };
  }
  if (p[2] === 'claim' && p.length === 5 && EPOCH.test(p[3]!) && ID.test(p[4]!)) {
    return { task, part: 'claim', epoch: Number(p[3]), worker: p[4]! };
  }
  return undefined;
}

export interface ReplicatedStore {
  /** Greatest write per key; a `remove` is a tombstone. */
  readonly writes: ReadonlyMap<string, TaskWrite>;
}

export type StoreRefusalReason = 'bad-key' | 'clock-ahead' | 'too-large';
export interface StoreRefusal {
  readonly reason: StoreRefusalReason;
  readonly cause: string;
  readonly fix: string;
}

export type TaskAdmitOutcome = 'won' | 'duplicate' | 'lost' | 'ignored' | 'refused';
export interface TaskAdmitResult {
  readonly state: ReplicatedStore;
  readonly outcome: TaskAdmitOutcome;
  readonly refusal?: StoreRefusal;
}

export const emptyReplicatedStore = (): ReplicatedStore => ({ writes: new Map() });

/** Total order: the fold order, then origin, then payload text (only a misbehaving signer reuses a wid with other content). Positive = `a` wins. */
export function compareTaskWrites(a: TaskWrite, b: TaskWrite): number {
  const c = compareWrites({ key: a.key, kind: a.kind, at: a.at, wid: a.wid }, { key: b.key, kind: b.kind, at: b.at, wid: b.wid });
  if (c !== 0) {
    return c;
  }
  if (a.origin !== b.origin) {
    return a.origin < b.origin ? -1 : 1;
  }
  const pa = JSON.stringify(a.payload ?? null);
  const pb = JSON.stringify(b.payload ?? null);
  return pa < pb ? -1 : pa > pb ? 1 : 0;
}

/** Admission rules that read only the write and `now` (never the store). */
export function checkTaskWrite(write: TaskWrite, now: number): StoreRefusal | undefined {
  if (write.key.endsWith('/status')) {
    return { reason: 'bad-key', cause: `key ${write.key} is a status key: status is derived from claim, result and cancel, never stored`, fix: 'write the fact (claim, result, cancel) and read the derived status' };
  }
  if (parseTaskKey(write.key) === undefined) {
    return { reason: 'bad-key', cause: `key ${write.key} is not a task key`, fix: 'use task/<id>/spec, task/<id>/cancel, task/<id>/claim/<epoch>/<worker> or task/<id>/result/<epoch>/<worker> (id of 1 to 64 letters, digits, - or _)' };
  }
  if (write.at > now + SKEW_SECONDS) {
    return { reason: 'clock-ahead', cause: `write ${write.wid} is dated ${write.at - now} s ahead of this machine, the maximum is ${SKEW_SECONDS} s`, fix: 'fix the clock of the signing machine (time sync), then write again' };
  }
  if (write.payload !== undefined && JSON.stringify(write.payload).length > PAYLOAD_MAX_BYTES) {
    return { reason: 'too-large', cause: `payload of ${write.key} is above ${PAYLOAD_MAX_BYTES} bytes`, fix: 'keep only a reference in the write and store the content elsewhere' };
  }
  return undefined;
}

export function admitTaskWrite(state: ReplicatedStore, write: TaskWrite, now: number): TaskAdmitResult {
  const refusal = checkTaskWrite(write, now);
  if (refusal !== undefined) {
    return { state, outcome: 'refused', refusal };
  }
  // A put older than the horizon never changes anything: its remove may be forgotten already.
  if (write.kind === 'put' && write.at < now - RETENTION_SECONDS) {
    return { state, outcome: 'ignored' };
  }
  const cur = state.writes.get(write.key);
  if (cur === undefined) {
    return { state: { writes: new Map(state.writes).set(write.key, write) }, outcome: 'won' };
  }
  const c = compareTaskWrites(write, cur);
  if (c === 0) {
    return { state, outcome: 'duplicate' };
  }
  if (c < 0) {
    return { state, outcome: 'lost' };
  }
  return { state: { writes: new Map(state.writes).set(write.key, write) }, outcome: 'won' };
}

/** Per-key maximum: commutative, associative, idempotent. */
export function mergeReplicatedStores(a: ReplicatedStore, b: ReplicatedStore): ReplicatedStore {
  const writes = new Map(a.writes);
  for (const [k, x] of b.writes) {
    const cur = writes.get(k);
    if (cur === undefined || compareTaskWrites(x, cur) > 0) {
      writes.set(k, x);
    }
  }
  return { writes };
}

/** Forgets the tombstones older than the retention (31 days). Winners that are puts are never forgotten here (open tasks keep their facts). */
export function forgetOldWrites(state: ReplicatedStore, now: number): ReplicatedStore {
  const floor = now - RETENTION_SECONDS;
  const writes = new Map<string, TaskWrite>();
  for (const [k, x] of state.writes) if (!(x.kind === 'remove' && x.at < floor)) {
    writes.set(k, x);
  }
  return { writes };
}

/** Order-independent text of the state: equal text = equal state. */
export function canonicalReplicated(state: ReplicatedStore): string {
  return JSON.stringify([...state.writes.entries()].sort(([x], [y]) => (x < y ? -1 : 1)));
}

export interface SummaryEntry {
  readonly at: number;
  readonly wid: string;
  readonly kind: 'put' | 'remove';
}
/** What a machine has: key -> (at, wid, kind). Small at home scale (distributed-mode.md 6.4). */
export type SyncSummary = ReadonlyMap<string, SummaryEntry>;

export function summaryOf(state: ReplicatedStore): SyncSummary {
  const m = new Map<string, SummaryEntry>();
  for (const [k, x] of state.writes) m.set(k, { at: x.at, wid: x.wid, kind: x.kind });
  return m;
}

const stub = (key: string, e: SummaryEntry) => ({ key, kind: e.kind, at: e.at, wid: e.wid });

/** Given my summary and the peer's: keys I must send (peer lacks them or holds an older write) and keys I must ask (the reverse). Sorted. */
export function planSync(mine: SyncSummary, theirs: SyncSummary): { readonly send: readonly string[]; readonly ask: readonly string[] } {
  const send: string[] = [];
  const ask: string[] = [];
  for (const [k, m] of mine) {
    const t = theirs.get(k);
    if (t === undefined || compareWrites(stub(k, m), stub(k, t)) > 0) {
      send.push(k);
    }
  }
  for (const [k, t] of theirs) {
    const m = mine.get(k);
    if (m === undefined || compareWrites(stub(k, t), stub(k, m)) > 0) {
      ask.push(k);
    }
  }
  return { send: send.sort(), ask: ask.sort() };
}

/** The writes held for these keys (a key I do not hold is skipped: the plan was made from my own summary). */
export function writesFor(state: ReplicatedStore, keys: readonly string[]): TaskWrite[] {
  const out: TaskWrite[] = [];
  for (const k of keys) {
    const x = state.writes.get(k);
    if (x !== undefined) {
      out.push(x);
    }
  }
  return out;
}
