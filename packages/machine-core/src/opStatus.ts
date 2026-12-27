import { randomUUID } from 'node:crypto';
import { OP_ID_PATTERN } from './policy.js';
import { isUuid } from './reference.js';

// The `op-status` frame (policy-deltas-candidate.md 3.2, 12 "Decisions taken during P5"): an UNSIGNED, DISPLAY-ONLY answer from a target about the restriction ops
// the sender signed. The op id (random, 128 bits) is the capability: the answer holds no command, no entry, nothing that is not already the sender's.
// It never grants a right and never feeds `reads` (only a verified `policy-read` does).
//
//   request  { "type": "op-status", "id": uuid, "ids": [opId, ...] }          (1 to OP_STATUS_MAX_IDS, no signature)
//   answer   { "type": "op-status", "id", "now", "opsLevel", "store", "retainedCount", "results": [{ "id", "state" }, ...] }  (or the usual "refused")

export const OP_STATUS_TYPE = 'op-status';
export const OP_STATUS_MAX_IDS = 64;
/** A page polls while a restriction is waiting; the answer is a cheap read. */
export const MAX_OP_STATUS_PER_MINUTE = 30;

/** What the target holds: `old-layout` never admitted an op (no status row exists), the others are the loader's verdict. */
export const OPS_STORE_STATES = ['old-layout', 'ok', 'damaged', 'missing', 'rolled-back', 'io'] as const;
export type OpsStoreState = (typeof OPS_STORE_STATES)[number];

/** `refused:<reason>` and `deferred:<reason>` carry a closed reason of the target (a bounded token, never a free text). */
export type OpState = 'admitted' | 'lifted' | 'shadowed' | 'unknown' | `refused:${string}` | `deferred:${string}`;
export interface OpStatusEntry {
  id: string;
  state: OpState;
}

/** What the target extracts from its store, no I/O: the retained ids, the covered ids and the two status logs of the newest generation. */
export interface OpStatusView {
  store: OpsStoreState;
  retained: string[];
  covered: string[];
  admissions: Array<{ id: string; outcome: 'admitted' | 'refused'; reason?: string }>;
  deferred: Array<{ id: string; reason: string }>;
  /** MACH-239: the status of the format 2 ops (allow writes), independent of the restriction store: `admitted` (one write is in force), `shadowed` (a later write wins), `refused:<reason>`, `deferred:<reason>`. */
  writes?: Array<{ id: string; state: OpState }>;
}

export interface OpStatusRequest {
  type: typeof OP_STATUS_TYPE;
  id: string;
  ids: string[];
}

export function buildOpStatusRequest(ids: readonly string[]): OpStatusRequest {
  if (ids.length === 0) {
    throw new Error('op-status needs at least one op id: nothing to ask');
  }
  if (ids.length > OP_STATUS_MAX_IDS) {
    throw new Error(`op-status takes at most ${OP_STATUS_MAX_IDS} op ids per question (got ${ids.length}): ask in batches`);
  }
  return { type: OP_STATUS_TYPE, id: randomUUID(), ids: [...ids] };
}

export type ParsedOpStatusRequest = { ok: true; request: { id: string; ids: string[] } } | { ok: false; message: string };

export function parseOpStatusRequest(message: unknown): ParsedOpStatusRequest {
  const fail = (why: string): ParsedOpStatusRequest => ({ ok: false, message: `op-status: ${why}` });
  if (typeof message !== 'object' || message === null || Array.isArray(message)) {
    return fail('the frame must be an object');
  }
  const m = message as Record<string, unknown>;
  for (const key of Object.keys(m)) if (key !== 'type' && key !== 'id' && key !== 'ids') {
    return fail(`unknown field "${key.slice(0, 40).replace(/[^\x20-\x7e]/g, '?')}"`);
  }
  if (m['type'] !== OP_STATUS_TYPE) {
    return fail(`type must be "${OP_STATUS_TYPE}"`);
  }
  if (typeof m['id'] !== 'string' || !isUuid(m['id'])) {
    return fail('id must be a uuid');
  }
  const ids = m['ids'];
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > OP_STATUS_MAX_IDS) {
    return fail(`ids must be a list of 1 to ${OP_STATUS_MAX_IDS} op ids`);
  }
  for (const x of ids) if (typeof x !== 'string' || !OP_ID_PATTERN.test(x)) {
    return fail('every id must be an op id (22 characters of base64url)');
  }
  if (new Set(ids).size !== ids.length) {
    return fail('an op id is listed twice');
  }
  return { ok: true, request: { id: m['id'], ids: ids as string[] } };
}

/**
 * The state of each asked id, in the order of the question. An op still retained is `admitted` (in force); an op that is covered, or was admitted and is no
 * longer retained, is `lifted` (a whole policy that read it, or a reset, dropped it); then the refusal and deferral rows; else `unknown`. A target in the old
 * layout, or whose store cannot be read, has no status row to give: `unknown`, whatever it holds (decision 46); `store` says why.
 */
export function deriveOpStatus(view: OpStatusView, ids: readonly string[]): OpStatusEntry[] {
  const usable = view.store === 'ok';
  const retained = new Set(view.retained);
  const covered = new Set(view.covered);
  const rows = new Map(view.admissions.map((r) => [r.id, r] as const));
  const held = new Map(view.deferred.map((d) => [d.id, d] as const));
  const writes = new Map((view.writes ?? []).map((w) => [w.id, w.state] as const));
  return ids.map((id): OpStatusEntry => {
    const write = writes.get(id);
    if (write !== undefined) {
      return { id, state: write };
    }
    if (!usable) {
      return { id, state: 'unknown' };
    }
    if (retained.has(id)) {
      return { id, state: 'admitted' };
    }
    if (covered.has(id)) {
      return { id, state: 'lifted' };
    }
    const row = rows.get(id);
    if (row?.outcome === 'admitted') {
      return { id, state: 'lifted' };
    }
    if (row?.outcome === 'refused') {
      return { id, state: `refused:${row.reason ?? 'unknown'}` };
    }
    const wait = held.get(id);
    if (wait !== undefined) {
      return { id, state: `deferred:${wait.reason}` };
    }
    return { id, state: 'unknown' };
  });
}

export interface OpStatusAnswer {
  type: typeof OP_STATUS_TYPE;
  id: string;
  /** Epoch seconds on the answering machine (feeds the clock-skew warning). */
  now: number;
  /** The op level this build admits (`POLICY_OP_LEVEL`); 0: it cannot hold ops. */
  opsLevel: number;
  store: OpsStoreState;
  retainedCount: number;
  results: OpStatusEntry[];
  /** MACH-239 (D-237-1): present, and `true`, only when this build admits format 2 ops (allow writes). The op level stays 1. */
  writes?: true;
}

export function buildOpStatusAnswer(input: { id: string; now: number; opsLevel: number; view: OpStatusView; ids: readonly string[]; writes?: boolean }): OpStatusAnswer {
  return {
    type: OP_STATUS_TYPE,
    id: input.id,
    now: input.now,
    opsLevel: input.opsLevel,
    store: input.view.store,
    retainedCount: input.view.store === 'ok' ? input.view.retained.length : 0,
    results: deriveOpStatus(input.view, input.ids),
    ...(input.writes === true ? { writes: true as const } : {}),
  };
}

export type ParsedOpStatusAnswer = { ok: true; answer: OpStatusAnswer } | { ok: false; message: string };

const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const STATE_PATTERN = /^(?:admitted|lifted|shadowed|unknown|(?:refused|deferred):[a-z][a-z0-9-]{0,39})$/;
const ANSWER_KEYS = ['type', 'id', 'now', 'opsLevel', 'store', 'retainedCount', 'results', 'writes'];

/** Strict, like every frame: an unknown field, a free text in a state or an answer about other ids is an incompatible version, never ignored. */
export function parseOpStatusAnswer(raw: unknown, expectedId: string, askedIds: readonly string[]): ParsedOpStatusAnswer {
  const bad = (why: string): ParsedOpStatusAnswer => ({ ok: false, message: `the peer answered op-status with a malformed answer (${why}): it runs an incompatible version` });
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return bad('not an object');
  }
  const a = raw as Record<string, unknown>;
  if (a['type'] !== OP_STATUS_TYPE || a['id'] !== expectedId) {
    return bad('it answers another request');
  }
  for (const key of Object.keys(a)) if (!ANSWER_KEYS.includes(key)) {
    return bad(`unknown field "${key.slice(0, 40).replace(/[^\x20-\x7e]/g, '?')}"`);
  }
  if (!isCount(a['now']) || !isCount(a['opsLevel']) || !isCount(a['retainedCount'])) {
    return bad('counters');
  }
  if (typeof a['store'] !== 'string' || !(OPS_STORE_STATES as readonly string[]).includes(a['store'])) {
    return bad('store state');
  }
  const results = a['results'];
  if (!Array.isArray(results) || results.length !== askedIds.length) {
    return bad('results');
  }
  const entries: OpStatusEntry[] = [];
  for (const [i, r] of results.entries()) {
    if (typeof r !== 'object' || r === null || Array.isArray(r)) {
      return bad('result');
    }
    const { id, state, ...rest } = r as Record<string, unknown>;
    if (Object.keys(rest).length > 0 || id !== askedIds[i] || typeof state !== 'string' || !STATE_PATTERN.test(state)) {
      return bad('result');
    }
    entries.push({ id: id as string, state: state as OpState });
  }
  if ('writes' in a && a['writes'] !== true) {
    return bad('writes must be true when present');
  }
  return { ok: true, answer: { type: OP_STATUS_TYPE, id: expectedId, now: a['now'], opsLevel: a['opsLevel'], store: a['store'] as OpsStoreState, retainedCount: a['retainedCount'], results: entries, ...(a['writes'] === true ? { writes: true as const } : {}) } };
}
