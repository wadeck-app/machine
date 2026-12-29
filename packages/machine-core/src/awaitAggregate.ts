import { isRecord } from './isRecord.js';
// The origin-side aggregate of an awaited call (awaited-call.md sections 2.3 to 2.5). Pure: no I/O, no clock, no timer. Time (`tick`), the liveness
// probes (`probe`) and the outcomes received from the peers (`outcome`) are events; thresholds are inputs (AwaitSettings). The state is plain JSON
// (it is persisted in `awaits.json` by the daemon) and every reduction returns a new state.
//
// Guarantees: outcomes are commutative and idempotent (any order, any replay: same result; the first outcome of a sender wins). Probes are
// order-dependent by nature (a miss followed by an answer resets the count). An outcome always beats an `unreachable` mark in the live view.

export type AwaitMachineState = 'applied' | 'refused' | 'failed' | 'ignored' | 'blocked' | 'unavailable' | 'pending-delivered-on-wake' | 'unreachable' | 'awaiting';

/** Thresholds, all inputs: nothing is hidden in the code. `probeMisses` >= 1, `ceilingMs` >= 1, `maxReasonChars` >= 1. */
export interface AwaitSettings {
  /** U1: consecutive missed probes after the decision before a silent node is unreachable (`log.awaitProbeMisses`). */
  probeMisses: number;
  /** U2: from the submit, every awake node still silent is unreachable; an undecided command is NotDecided (`log.awaitCeilingSeconds` in ms). */
  ceilingMs: number;
  /** Bound of `reason` and `fix` of a body (the refused first stderr line: 200). */
  maxReasonChars: number;
}

export interface AwaitMachineRef {
  uuid: string;
  name: string;
}

export interface AwaitSleeperRef extends AwaitMachineRef {
  /** A machine the log left aside: code `left-aside` instead of `asleep`. */
  leftAside?: boolean;
}

/** The `log-outcome` body v1 (awaited-call.md section 2.3). The wire decoder (W2) validates the types; this reducer only reads them. */
export interface AwaitOutcomeBody {
  v: 1;
  proposalId: string;
  index: number;
  /** `blocked`: the actor queue of the node waits for the operator; not final. */
  state: 'done' | 'failed' | 'blocked';
  kind?: 'refused' | 'unsupported' | 'ignored';
  code: string;
  exit?: number;
  reason?: string;
  fix?: string;
  blockedOn?: string;
  unavailable?: boolean;
  startedAt?: string;
  durationMs?: number;
  divergent: boolean;
  divergentSince?: number;
}

export type AwaitEvent =
  /** The decision of the command is known (certificate). */
  | { kind: 'decided'; index: number }
  /** A `log-outcome` received from `node` (uuid), already authenticated by the envelope. */
  | { kind: 'outcome'; node: string; body: AwaitOutcomeBody }
  /** Result of one liveness probe of `node` at `at` (ms). Only meaningful after the decision. */
  | { kind: 'probe'; node: string; ok: boolean; at: number }
  /** The clock moved to `now` (ms). */
  | { kind: 'tick'; now: number };

export type AwaitRejectCause = 'unsupported-version' | 'wrong-proposal' | 'not-in-frozen-set';

/** What the daemon must audit (`log.outcome.conflict`, rejected outcomes). No reason text: only ids and a closed cause. */
export type AwaitAuditEntry =
  | { kind: 'outcome-conflict'; node: string; proposalId: string }
  | { kind: 'outcome-rejected'; node: string; proposalId: string; cause: AwaitRejectCause };

export interface AwaitMachineOutcome {
  machine: string;
  uuid: string;
  state: AwaitMachineState;
  code: string;
  reason?: string;
  fix?: string;
  /** States `blocked` and `unavailable`: the id of the message at the head of the actor queue. */
  blockedOn?: string;
  exit?: number;
  divergent: boolean;
  divergentSince?: number;
  startedAt?: string;
  durationMs?: number;
}

export interface AwaitResult {
  id: string;
  index?: number;
  /** True when no awake machine is still awaited (unreachable and sleeping ones are terminal). */
  complete: boolean;
  machines: AwaitMachineOutcome[];
}

export interface AwaitNotDecided {
  kind: 'not-decided';
  id: string;
  code: 'not-decided';
  message: string;
  fix: string;
}

export type AwaitView = { kind: 'result'; result: AwaitResult } | AwaitNotDecided;

export interface AwaitState {
  id: string;
  submittedAt: number;
  settings: AwaitSettings;
  /** Frozen set A (awake at submission, self included) and S (sleepers). Never change. */
  awake: AwaitMachineRef[];
  asleep: AwaitSleeperRef[];
  index?: number;
  /** First outcome of each node of A. */
  outcomes: Record<string, AwaitOutcomeBody>;
  /** First outcome of each node of S (stored, never awaited, never counted). */
  bonus: Record<string, AwaitOutcomeBody>;
  /** Last "queue blocked" report of a node that has no final outcome yet. */
  blocked?: Record<string, AwaitOutcomeBody>;
  /** Consecutive missed probes per node of A. */
  misses: Record<string, number>;
  unreachable: Record<string, { code: 'no-answer' | 'no-outcome-in-time'; at: number }>;
  audit: AwaitAuditEntry[];
  /** What the call resolved (or rejected) with; set once, never changed. */
  settled?: AwaitView;
}

export function createAwait(input: { id: string; submittedAt: number; awake: AwaitMachineRef[]; asleep: AwaitSleeperRef[]; settings: AwaitSettings }): AwaitState {
  const { settings } = input;
  if (input.awake.length === 0) {
    throw new Error('createAwait: the awake set is empty: the submitter itself is always awake, pass at least self');
  }
  for (const [key, value] of Object.entries(settings)) {
    if (!Number.isInteger(value) || value < 1) {
      throw new Error(`createAwait: setting ${key} must be an integer >= 1, got ${String(value)}`);
    }
  }
  const seen = new Set<string>();
  for (const m of [...input.awake, ...input.asleep]) {
    if (seen.has(m.uuid)) {
      throw new Error(`createAwait: machine ${m.uuid} is listed twice (awake and asleep sets must be disjoint, no duplicate)`);
    }
    seen.add(m.uuid);
  }
  return {
    id: input.id,
    submittedAt: input.submittedAt,
    settings: { ...settings },
    awake: input.awake.map((m) => ({ uuid: m.uuid, name: m.name })),
    asleep: input.asleep.map((m) => ({ uuid: m.uuid, name: m.name, ...(m.leftAside === true ? { leftAside: true } : {}) })),
    outcomes: {},
    bonus: {},
    misses: {},
    unreachable: {},
    audit: [],
  };
}

// ----------------------------------------------------------------------------------------------------------------------------- reducer

export function reduceAwait(state: AwaitState, event: AwaitEvent): AwaitState {
  let next: AwaitState;
  switch (event.kind) {
    case 'decided':
      next = state.index === undefined ? { ...state, index: event.index } : state;
      break;
    case 'outcome':
      next = onOutcome(state, event.node, event.body);
      break;
    case 'probe':
      next = onProbe(state, event.node, event.ok, event.at);
      break;
    case 'tick':
      next = onTick(state, event.now);
      break;
  }
  return settle(next);
}

function onOutcome(state: AwaitState, node: string, body: AwaitOutcomeBody): AwaitState {
  if ((body.v as number) !== 1) {
    return audited(state, { kind: 'outcome-rejected', node, proposalId: body.proposalId, cause: 'unsupported-version' });
  }
  if (body.proposalId !== state.id) {
    return audited(state, { kind: 'outcome-rejected', node, proposalId: body.proposalId, cause: 'wrong-proposal' });
  }
  const inAwake = state.awake.some((m) => m.uuid === node);
  const inAsleep = state.asleep.some((m) => m.uuid === node);
  if (!inAwake && !inAsleep) {
    return audited(state, { kind: 'outcome-rejected', node, proposalId: body.proposalId, cause: 'not-in-frozen-set' });
  }
  if (body.state === 'blocked') {
    return { ...state, index: state.index ?? body.index, blocked: { ...state.blocked, [node]: body } };
  }
  const slot = inAwake ? 'outcomes' : 'bonus';
  const known = state[slot][node];
  if (known !== undefined) {
    return canonical(known) === canonical(body) ? state : audited(state, { kind: 'outcome-conflict', node, proposalId: state.id });
  }
  // An outcome carries the slot: it implies the decision, whatever the order of arrival.
  return { ...state, index: state.index ?? body.index, [slot]: { ...state[slot], [node]: body } };
}

function onProbe(state: AwaitState, node: string, ok: boolean, at: number): AwaitState {
  if (state.settled !== undefined || state.index === undefined) {
    return state;
  }
  if (!state.awake.some((m) => m.uuid === node) || state.outcomes[node] !== undefined || state.unreachable[node] !== undefined) {
    return state;
  }
  const misses = ok ? 0 : (state.misses[node] ?? 0) + 1;
  const next = { ...state, misses: { ...state.misses, [node]: misses } };
  if (misses >= state.settings.probeMisses) {
    next.unreachable = { ...state.unreachable, [node]: { code: 'no-answer', at } };
  }
  return next;
}

function onTick(state: AwaitState, now: number): AwaitState {
  if (state.settled !== undefined || now - state.submittedAt < state.settings.ceilingMs) {
    return state;
  }
  if (state.index === undefined) {
    return { ...state, settled: notDecided(state.id) };
  }
  const unreachable = { ...state.unreachable };
  for (const m of state.awake) {
    if (state.outcomes[m.uuid] === undefined && unreachable[m.uuid] === undefined) {
      unreachable[m.uuid] = { code: 'no-outcome-in-time', at: now };
    }
  }
  return { ...state, unreachable };
}

function settle(state: AwaitState): AwaitState {
  if (state.settled !== undefined || state.index === undefined) {
    return state;
  }
  const open = state.awake.some((m) => state.outcomes[m.uuid] === undefined && state.unreachable[m.uuid] === undefined);
  return open ? state : { ...state, settled: project(state, false) };
}

function audited(state: AwaitState, entry: AwaitAuditEntry): AwaitState {
  const key = JSON.stringify(entry);
  return state.audit.some((e) => JSON.stringify(e) === key) ? state : { ...state, audit: [...state.audit, entry] };
}

// ----------------------------------------------------------------------------------------------------------------------------- views

/** What the call resolves with: undefined while awaited, then frozen (a late outcome never changes it). */
export function awaitSettled(state: AwaitState): AwaitView | undefined {
  return state.settled;
}

/** The current view, late outcomes included (what `result(id)` shows). The settled one when the call is over and nothing is late. */
export function awaitProgress(state: AwaitState): AwaitView {
  return state.settled?.kind === 'not-decided' ? state.settled : project(state, true);
}

function notDecided(id: string): AwaitNotDecided {
  return {
    kind: 'not-decided',
    id,
    code: 'not-decided',
    message: `the command ${id} was not decided before the ceiling: its outcome is UNKNOWN, not "not applied"`,
    fix: `read the result of ${id} later; do not resubmit blindly (a pending command can still be decided and applied)`,
  };
}

function unreachableFix(id: string): string {
  return `unknown, not "not applied": the machine may still apply it and its late outcome is stored; read the result of ${id} later`;
}

function project(state: AwaitState, withBonus: boolean): AwaitView {
  const machines: AwaitMachineOutcome[] = [];
  let complete = state.index !== undefined;
  for (const m of state.awake) {
    const o = state.outcomes[m.uuid];
    const u = state.unreachable[m.uuid];
    if (o !== undefined) {
      machines.push(fromBody(m, o, state.settings));
    } else if (state.blocked?.[m.uuid] !== undefined) {
      complete = false;
      machines.push(fromBody(m, state.blocked[m.uuid] as AwaitOutcomeBody, state.settings));
    } else if (u !== undefined) {
      machines.push({ machine: m.name, uuid: m.uuid, state: 'unreachable', code: u.code, fix: unreachableFix(state.id), divergent: false });
    } else {
      complete = false;
      machines.push({ machine: m.name, uuid: m.uuid, state: 'awaiting', code: 'awaiting', divergent: false });
    }
  }
  for (const m of state.asleep) {
    const o = withBonus ? (state.bonus[m.uuid] ?? state.blocked?.[m.uuid]) : undefined;
    machines.push(o !== undefined ? fromBody(m, o, state.settings) : { machine: m.name, uuid: m.uuid, state: 'pending-delivered-on-wake', code: m.leftAside === true ? 'left-aside' : 'asleep', divergent: false });
  }
  machines.sort((a, b) => (a.machine < b.machine ? -1 : a.machine > b.machine ? 1 : a.uuid < b.uuid ? -1 : a.uuid > b.uuid ? 1 : 0));
  return { kind: 'result', result: { id: state.id, ...(state.index !== undefined ? { index: state.index } : {}), complete, machines } };
}

function fromBody(m: AwaitMachineRef, b: AwaitOutcomeBody, settings: AwaitSettings): AwaitMachineOutcome {
  // An unknown state is failed-like, never applied (awaited-call.md section 5).
  const unavailable = b.state === 'blocked' && b.unavailable === true;
  const state: AwaitMachineState = b.state === 'done' ? (b.kind === 'ignored' ? 'ignored' : 'applied') : b.state === 'blocked' ? (unavailable ? 'unavailable' : 'blocked') : b.state === 'failed' && b.kind === 'refused' ? 'refused' : 'failed';
  const out: AwaitMachineOutcome = { machine: m.name, uuid: m.uuid, state, code: unavailable ? 'actor-unavailable' : b.code, divergent: b.divergent === true };
  if (b.blockedOn !== undefined) {
    out.blockedOn = b.blockedOn;
  }
  if (b.reason !== undefined) {
    out.reason = printable(b.reason, settings.maxReasonChars);
  }
  if (b.fix !== undefined) {
    out.fix = printable(b.fix, settings.maxReasonChars);
  }
  if (b.exit !== undefined) {
    out.exit = b.exit;
  }
  if (b.divergentSince !== undefined) {
    out.divergentSince = b.divergentSince;
  }
  if (b.startedAt !== undefined) {
    out.startedAt = b.startedAt;
  }
  if (b.durationMs !== undefined) {
    out.durationMs = b.durationMs;
  }
  return out;
}

/** Printable ASCII only (anything else becomes `?`), at most `max` chars. */
function printable(text: string, max: number): string {
  return text.replace(/[^\x20-\x7e]/g, '?').slice(0, max);
}

/** JSON with sorted keys: two bodies are the same outcome when this is equal. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(',')}]`;
  }
  if (isRecord(value)) {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
