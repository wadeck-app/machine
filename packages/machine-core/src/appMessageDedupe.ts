import { DOCUMENT_SKEW_SECONDS } from './document.js';

// Persistent dedupe of consumed app-message ids (distributed-mode.md 6.1, plan step 2). Pure: the state goes in and comes out, no clock, no file.
// Exactly-once is at-least-once on the wire plus this set, checked BEFORE the handler. A crash between "started" and "done" cannot be told from a
// handler that never ran: it is reported as `in-doubt` and the handler is NOT run again (at most once), the person or the tool decides.

/** Handled ids are kept at least this long (seconds). */
export const DEDUPE_MIN_TTL_SECONDS = 7 * 86_400;
/** Live ids kept at most. A full store refuses a NEW id loudly: forgetting a live id would run its handler twice. */
export const DEDUPE_MAX_ENTRIES = 4096;

export interface DedupeEntry {
  state: 'started' | 'done';
  /** Epoch seconds until which the id must be remembered. */
  keepUntil: number;
}

export interface DedupeState {
  v: 1;
  entries: Record<string, DedupeEntry>;
}

export const emptyDedupe = (): DedupeState => ({ v: 1, entries: {} });

/** The later of `handledAt + 7 days` and `notAfter + 2 skews`: a message that lives 30 days must still be a duplicate when its retry arrives on day 29 (the ack may have been lost). */
export function dedupeKeepUntil(handledAt: number, notAfter: number, skewSeconds: number = DOCUMENT_SKEW_SECONDS): number {
  return Math.max(handledAt + DEDUPE_MIN_TTL_SECONDS, notAfter + 2 * skewSeconds);
}

export function pruneDedupe(state: DedupeState, now: number): DedupeState {
  const entries: Record<string, DedupeEntry> = {};
  for (const [id, e] of Object.entries(state.entries)) if (e.keepUntil >= now) {
    entries[id] = e;
  }
  return { v: 1, entries };
}

export type BeginResult =
  | { decision: 'run'; state: DedupeState }
  | { decision: 'duplicate' | 'in-doubt'; state: DedupeState }
  | { decision: 'full'; state: DedupeState; live: number };

/** Decides about one arrival and, for `run`, returns the state with the id recorded as `started` (to be written BEFORE the handler runs). */
export function beginConsume(state: DedupeState, id: string, notAfter: number, now: number, options: { cap?: number; skewSeconds?: number } = {}): BeginResult {
  const pruned = pruneDedupe(state, now);
  const known = pruned.entries[id];
  if (known !== undefined) {
    return { decision: known.state === 'done' ? 'duplicate' : 'in-doubt', state: pruned };
  }
  const live = Object.keys(pruned.entries).length;
  if (live >= (options.cap ?? DEDUPE_MAX_ENTRIES)) {
    return { decision: 'full', state: pruned, live };
  }
  return { decision: 'run', state: { v: 1, entries: { ...pruned.entries, [id]: { state: 'started', keepUntil: dedupeKeepUntil(now, notAfter, options.skewSeconds) } } } };
}

export function finishConsume(state: DedupeState, id: string): DedupeState {
  const e = state.entries[id];
  return e === undefined ? state : { v: 1, entries: { ...state.entries, [id]: { ...e, state: 'done' } } };
}

/** The handler threw: the id is released so the sender's retry runs it again. */
export function abandonConsume(state: DedupeState, id: string): DedupeState {
  const { [id]: _removed, ...rest } = state.entries;
  return { v: 1, entries: rest };
}

export function assertDedupeState(raw: unknown): DedupeState {
  const o = raw as { v?: unknown; entries?: unknown } | null;
  if (typeof o !== 'object' || o === null || o.v !== 1 || typeof o.entries !== 'object' || o.entries === null || Array.isArray(o.entries)) {
    throw new Error('unexpected shape');
  }
  for (const [id, e] of Object.entries(o.entries)) {
    const x = e as { state?: unknown; keepUntil?: unknown } | null;
    if (typeof x !== 'object' || x === null || (x.state !== 'started' && x.state !== 'done') || !Number.isSafeInteger(x.keepUntil)) {
      throw new Error(`bad entry for ${id}`);
    }
  }
  return o as DedupeState;
}
