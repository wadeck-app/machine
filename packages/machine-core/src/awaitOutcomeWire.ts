import type { AwaitOutcomeBody } from './awaitAggregate.js';

// The wire body of `log-outcome` v1 (awaited-call.md section 2.3). Pure: the node builds it from its own outcome, the origin decodes it. Closed code set, a bounded
// printable-ASCII `reason` for a REFUSED outcome (the tool's own first stderr line), a blocked queue or a lost attachment only; never args, stdout, stderr beyond that line, or the machine's own cause text.

/** The closed set of `code`: a short stable code, never free text. */
export const OUTCOME_CODES = ['ok', 'refused', 'unsupported', 'not-allowed-here', 'alias-unknown', 'timeout', 'start-failed', 'output-too-large', 'exit-nonzero', 'outcome-unknown-after-crash', 'applier-threw', 'no-applier', 'actor-blocked', 'ignored', 'skipped', 'attachment-lost'] as const;

/** The body plus the node it speaks for: the receiver refuses a body whose `node` is not the signer of the envelope. */
export type AwaitOutcomeWire = AwaitOutcomeBody & { node: string };

export interface OutcomeReportInput {
  proposalId: string;
  index: number;
  /** This machine's uuid. */
  node: string;
  state: 'done' | 'failed' | 'blocked';
  kind?: 'refused' | 'unsupported' | 'ignored';
  code?: string;
  exit?: number;
  durationMs?: number;
  startedAt?: string;
  /** Used for a refused or ignored outcome and for a blocked queue (all come from an actor or a tool). */
  reason?: string;
  /** Blocked queue only: the id of the message at its head. */
  blockedOn?: string;
  /** Blocked queue only: the actor answered `unavailable`. The state stays `blocked` on the wire, so an older origin reads it as blocked. */
  unavailable?: boolean;
  divergent: boolean;
  divergentSince?: number;
}

const printable = (s: string, max: number): string => {
  const ascii = s.replace(/[^\x20-\x7e]/g, '?');
  // a cut is visible to the reader
  return ascii.length > max ? `${ascii.slice(0, Math.max(0, max - 3))}...`.slice(0, max) : ascii;
};

/** Throws, naming the cause and the fix, when the outcome carries a code outside the closed set or none where none can be implied. */
export function buildOutcomeBody(i: OutcomeReportInput, o: { maxReasonChars: number }): AwaitOutcomeWire {
  const code = i.code ?? (i.state === 'done' ? (i.kind === 'refused' ? 'refused' : 'ok') : i.kind === 'unsupported' ? 'unsupported' : undefined);
  if (code === undefined) {
    throw new Error(`the failed outcome of ${i.proposalId} (index ${i.index}) has no code: the applier must set one of ${OUTCOME_CODES.join(', ')} (ApplyFailure detail)`);
  }
  if (!(OUTCOME_CODES as readonly string[]).includes(code)) {
    throw new Error(`the outcome code "${code}" of ${i.proposalId} is not in the closed set (${OUTCOME_CODES.join(', ')}): fix the applier, or extend OUTCOME_CODES on every machine`);
  }
  return {
    v: 1,
    proposalId: i.proposalId,
    index: i.index,
    node: i.node,
    // the node records a refusal as done (not a failure of the machine); on the wire it is `failed` + kind `refused`, which is what the aggregate reads as "refused"
    state: i.kind === 'refused' ? 'failed' : i.state,
    ...(i.kind !== undefined ? { kind: i.kind } : {}),
    code,
    ...(i.exit !== undefined ? { exit: i.exit } : {}),
    ...((i.kind === 'refused' || i.kind === 'ignored' || i.state === 'blocked' || code === 'attachment-lost') && i.reason !== undefined ? { reason: printable(i.reason, o.maxReasonChars) } : {}),
    ...(i.state === 'blocked' && i.blockedOn !== undefined ? { blockedOn: i.blockedOn } : {}),
    ...(i.state === 'blocked' && i.unavailable === true ? { unavailable: true } : {}),
    ...(i.startedAt !== undefined ? { startedAt: i.startedAt } : {}),
    ...(i.durationMs !== undefined ? { durationMs: i.durationMs } : {}),
    divergent: i.divergent,
    ...(i.divergentSince !== undefined ? { divergentSince: i.divergentSince } : {}),
  };
}

export type DecodeOutcomeResult = { ok: true; body: AwaitOutcomeWire } | { ok: false; cause: string };

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const whole = (x: unknown, min: number): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= min;

/**
 * Strict v1 decoder, unknown fields ignored. A body with another `v` is passed on as it is (only `proposalId` must be readable): the aggregate refuses it
 * with the cause in the audit, it is never read as v1.
 */
export function decodeOutcomeBody(raw: unknown, o: { maxReasonChars: number }): DecodeOutcomeResult {
  const fail = (cause: string): DecodeOutcomeResult => ({ ok: false, cause: `log-outcome is malformed (${cause}): the sender runs an incompatible build; update it with \`machine cli update\`` });
  if (!isObject(raw)) {
    return fail('not an object');
  }
  if (typeof raw['proposalId'] !== 'string' || raw['proposalId'] === '') {
    return fail('proposalId must be a non-empty string');
  }
  if (raw['v'] !== 1) {
    return typeof raw['v'] === 'number' ? { ok: true, body: raw as unknown as AwaitOutcomeWire } : fail('v must be a number');
  }
  if (typeof raw['node'] !== 'string' || raw['node'] === '') {
    return fail('node must be a non-empty string');
  }
  if (!whole(raw['index'], 1)) {
    return fail('index must be a whole number >= 1');
  }
  if (raw['state'] !== 'done' && raw['state'] !== 'failed' && raw['state'] !== 'blocked') {
    return fail('state must be "done", "failed" or "blocked"');
  }
  if (raw['kind'] !== undefined && raw['kind'] !== 'refused' && raw['kind'] !== 'unsupported' && raw['kind'] !== 'ignored') {
    return fail('kind must be "refused", "unsupported" or "ignored"');
  }
  if (typeof raw['code'] !== 'string' || !(OUTCOME_CODES as readonly string[]).includes(raw['code'])) {
    return fail(`code must be one of ${OUTCOME_CODES.join(', ')}`);
  }
  if (raw['exit'] !== undefined && !whole(raw['exit'], 0)) {
    return fail('exit must be a whole number >= 0');
  }
  if (raw['durationMs'] !== undefined && !whole(raw['durationMs'], 0)) {
    return fail('durationMs must be a whole number >= 0');
  }
  if (raw['startedAt'] !== undefined && (typeof raw['startedAt'] !== 'string' || raw['startedAt'].length > 64)) {
    return fail('startedAt must be a short string');
  }
  if (typeof raw['divergent'] !== 'boolean') {
    return fail('divergent must be true or false');
  }
  if (raw['divergentSince'] !== undefined && !whole(raw['divergentSince'], 1)) {
    return fail('divergentSince must be a whole number >= 1');
  }
  const reason = raw['reason'];
  if (reason !== undefined && (typeof reason !== 'string' || reason.length > o.maxReasonChars || !/^[\x20-\x7e]*$/.test(reason))) {
    return fail(`reason must be printable ASCII of at most ${o.maxReasonChars} characters`);
  }
  if (raw['blockedOn'] !== undefined && (typeof raw['blockedOn'] !== 'string' || !/^[\x20-\x7e]{1,128}$/.test(raw['blockedOn']))) {
    return fail('blockedOn must be the id of a message');
  }
  if (raw['unavailable'] !== undefined && typeof raw['unavailable'] !== 'boolean') {
    return fail('unavailable must be true or false');
  }
  return {
    ok: true,
    body: {
      v: 1,
      proposalId: raw['proposalId'],
      index: raw['index'],
      node: raw['node'],
      state: raw['state'],
      ...(raw['kind'] !== undefined ? { kind: raw['kind'] as 'refused' | 'unsupported' | 'ignored' } : {}),
      code: raw['code'],
      ...(raw['exit'] !== undefined ? { exit: raw['exit'] as number } : {}),
      ...(reason !== undefined ? { reason: reason as string } : {}),
      ...(raw['blockedOn'] !== undefined ? { blockedOn: raw['blockedOn'] as string } : {}),
      ...(raw['unavailable'] !== undefined ? { unavailable: raw['unavailable'] as boolean } : {}),
      ...(raw['startedAt'] !== undefined ? { startedAt: raw['startedAt'] as string } : {}),
      ...(raw['durationMs'] !== undefined ? { durationMs: raw['durationMs'] as number } : {}),
      divergent: raw['divergent'],
      ...(raw['divergentSince'] !== undefined ? { divergentSince: raw['divergentSince'] as number } : {}),
    },
  };
}
