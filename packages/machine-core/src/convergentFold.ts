// MACH-236. Production pure fold of the convergent policy model (.claude/specs/2026-11-13_machine-network/convergent-policy-model.md).
// No I/O, no clock read (`now` is always a parameter), no mutation of its inputs: every function returns a new state.
// Expected failures are typed results, never exceptions.

export type FoldKind = 'put' | 'remove';

/** One write on one command key. `wid` = id of the document that first signed it (kept unchanged when a whole policy copies it). */
export interface FoldWrite {
  readonly key: string;
  readonly kind: FoldKind;
  /** Signed timestamp, seconds. */
  readonly at: number;
  readonly wid: string;
  /** Limits and entry expiry (`expires`, seconds) of the entry; the winning write's payload is the whole truth. */
  readonly payload?: { readonly expires?: number; readonly [extra: string]: unknown };
}

/** Legacy whole policy (body version 6 or older): a replacing base layer ordered by `version`, older than every write. */
export interface FoldBase {
  readonly version: number;
  readonly keys: readonly string[];
}

/** What admission needs of a signed document (signature and target are checked elsewhere). */
export interface FoldDoc {
  readonly id: string;
  readonly issuedAt: number;
  readonly notAfter: number;
  readonly writes: readonly FoldWrite[];
  readonly base?: FoldBase;
}

export interface FoldState {
  /** Greatest write per key; a `remove` is a tombstone. */
  readonly winners: ReadonlyMap<string, FoldWrite>;
  readonly base: FoldBase;
  /** Admitted document id -> digest of its content (duplicate versus id-conflict). */
  readonly ids: ReadonlyMap<string, string>;
  /** Retention horizon: `now - RETENTION_SECONDS`, never decreasing. */
  readonly floor: number;
  /** Counts the changes of the winners or the base. */
  readonly gen: number;
}

export type RefusalReason = 'expired' | 'window-too-long' | 'clock-ahead' | 'id-conflict';
export interface Refusal {
  readonly reason: RefusalReason;
  readonly cause: string;
  readonly fix: string;
}

/** `lost-to`: the incoming write lost against `against` (already held). `overrode`: it replaced `against`. */
export interface ShadowReport {
  readonly key: string;
  readonly direction: 'lost-to' | 'overrode';
  readonly write: FoldWrite;
  readonly against: FoldWrite;
}

export type FoldAdmitResult =
  | {
      readonly outcome: 'admitted';
      readonly shadowed: readonly ShadowReport[];
      /** Keys of puts older than the horizon (`older-than-horizon`): they changed nothing. */
      readonly ignored: readonly string[];
    }
  | { readonly outcome: 'duplicate' }
  | { readonly outcome: 'refused'; readonly refusal: Refusal };

/** Max future dating accepted at admission. */
export const SKEW_SECONDS = 120;
/** Max signed window of any document. */
export const WINDOW_MAX_SECONDS = 30 * 86_400;
/** Retention of a remove (31 days): no put older than it can still be admitted. */
export const RETENTION_SECONDS = WINDOW_MAX_SECONDS + 300;

const NO_BASE: FoldBase = { version: 0, keys: [] };

export const emptyFoldState = (): FoldState => ({ winners: new Map(), base: NO_BASE, ids: new Map(), floor: 0, gen: 0 });

/** Total order of two writes of one key: (at, restriction first, wid). Positive = `a` wins, 0 = same order position. */
export function compareWrites(a: FoldWrite, b: FoldWrite): number {
  if (a.at !== b.at) {
    return a.at - b.at;
  }
  const ra = a.kind === 'remove' ? 1 : 0;
  const rb = b.kind === 'remove' ? 1 : 0;
  if (ra !== rb) {
    return ra - rb;
  }
  return a.wid < b.wid ? -1 : a.wid > b.wid ? 1 : 0;
}

/** Admission rules that read only the document and `now` (never the store). Undefined = acceptable. `id-conflict` needs the state: see `admitDocument`. */
export function checkAdmission(doc: FoldDoc, now: number): Refusal | undefined {
  if (now > doc.notAfter) {
    return { reason: 'expired', cause: `document ${doc.id} expired at ${doc.notAfter}, now is ${now}`, fix: 'sign it again with a window that covers the delivery, and check the clock of both machines' };
  }
  if (doc.notAfter - doc.issuedAt > WINDOW_MAX_SECONDS) {
    return { reason: 'window-too-long', cause: `document ${doc.id} has a window of ${doc.notAfter - doc.issuedAt} s, the maximum is ${WINDOW_MAX_SECONDS} s (30 days)`, fix: 'sign it again with a window of at most 30 days' };
  }
  const ahead = [doc.issuedAt, ...doc.writes.map((w) => w.at)].find((t) => t > now + SKEW_SECONDS);
  if (ahead !== undefined) {
    return { reason: 'clock-ahead', cause: `document ${doc.id} is dated ${ahead - now} s ahead of this machine, the maximum is ${SKEW_SECONDS} s`, fix: 'fix the clock of the signing machine (time sync), then sign again' };
  }
  return undefined;
}

const digestOf = (d: FoldDoc): string => JSON.stringify(d);

/** A remove over a key still held by the legacy base must stay: dropping it would show the base entry again. */
function collect(winners: Map<string, FoldWrite>, base: FoldBase, floor: number): void {
  for (const [k, w] of winners) {
    if (w.kind === 'remove' && w.at < floor && !base.keys.includes(k)) {
      winners.delete(k);
    }
  }
}

export function admitDocument(state: FoldState, doc: FoldDoc, now: number): { state: FoldState; result: FoldAdmitResult } {
  const seen = state.ids.get(doc.id);
  if (seen !== undefined) {
    if (seen === digestOf(doc)) {
      return { state, result: { outcome: 'duplicate' } };
    }
    return {
      state,
      result: { outcome: 'refused', refusal: { reason: 'id-conflict', cause: `document id ${doc.id} was already admitted with other content`, fix: 'ids must never be reused: sign the change as a new document with a fresh id' } },
    };
  }
  const refusal = checkAdmission(doc, now);
  if (refusal !== undefined) {
    return { state, result: { outcome: 'refused', refusal } };
  }

  const floor = Math.max(state.floor, now - RETENTION_SECONDS);
  const winners = new Map(state.winners);
  const ids = new Map(state.ids).set(doc.id, digestOf(doc));
  const shadowed: ShadowReport[] = [];
  const ignored: string[] = [];
  let base = state.base;
  let changed = false;
  if (doc.base !== undefined && doc.base.version > base.version) {
    base = doc.base;
    changed = true;
  }
  for (const w of doc.writes) {
    // A put older than the horizon never changes anything: its remove may be forgotten already.
    if (w.kind === 'put' && w.at < floor) {
      ignored.push(w.key);
      continue;
    }
    const cur = winners.get(w.key);
    if (cur === undefined) {
      winners.set(w.key, w);
      changed = true;
      continue;
    }
    const c = compareWrites(w, cur);
    if (c > 0) {
      winners.set(w.key, w);
      shadowed.push({ key: w.key, direction: 'overrode', write: w, against: cur });
      changed = true;
    } else if (c < 0) {
      shadowed.push({ key: w.key, direction: 'lost-to', write: w, against: cur });
    }
  }
  collect(winners, base, floor);
  return { state: { winners, base, ids, floor, gen: state.gen + (changed ? 1 : 0) }, result: { outcome: 'admitted', shadowed, ignored } };
}

/** Moves the horizon without a document (the daemon's own clock); forgets the removes it passes. */
export function advanceHorizon(state: FoldState, now: number): FoldState {
  const floor = Math.max(state.floor, now - RETENTION_SECONDS);
  const winners = new Map(state.winners);
  collect(winners, state.base, floor);
  return { ...state, winners, floor };
}

/** Per-key maximum, highest base, highest horizon: commutative, associative, idempotent over the canonical state. */
export function mergeStates(a: FoldState, b: FoldState): FoldState {
  const floor = Math.max(a.floor, b.floor);
  const base = b.base.version > a.base.version ? b.base : a.base;
  const winners = new Map(a.winners);
  for (const [k, w] of b.winners) {
    const cur = winners.get(k);
    if (cur === undefined || compareWrites(w, cur) > 0) {
      winners.set(k, w);
    }
  }
  for (const [k, w] of winners) if (w.kind === 'put' && w.at < floor) {
    winners.delete(k);
  }
  collect(winners, base, floor);
  const ids = new Map(a.ids);
  // Same id with two digests cannot converge by arrival: keep the smaller digest, deterministically.
  for (const [id, d] of b.ids) {
    const cur = ids.get(id);
    if (cur === undefined || d < cur) {
      ids.set(id, d);
    }
  }
  return { winners, base, ids, floor, gen: Math.max(a.gen, b.gen) };
}

/** Allowed = the winning write is a put that has not expired; else the legacy base. An expired winner does not revive an older write. */
export function isAllowed(state: FoldState, key: string, now: number): boolean {
  const w = state.winners.get(key);
  if (w !== undefined) {
    return w.kind === 'put' && (w.payload?.expires === undefined || now < w.payload.expires);
  }
  return state.base.keys.includes(key);
}

/** Order-independent text of the convergent part of the state (winners and base): equal text = equal state. */
export function canonicalState(state: FoldState): string {
  return JSON.stringify({ base: state.base, winners: [...state.winners.entries()].sort(([x], [y]) => (x < y ? -1 : 1)) });
}
