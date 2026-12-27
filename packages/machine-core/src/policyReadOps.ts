import { buildReads, type BuiltReads } from './policyReads.js';
import { verifyPolicyOp, type SignedPolicyOp } from './policyOp.js';
import { buildPolicyReadAnswer, type PolicyReadAnswer, type PolicyReadData, type PolicyReadOps } from './policyRead.js';
import type { PolicyMode } from './policy.js';
import { printable } from './requests.js';

// `policy-read` extended with the retained restrictions (policy-deltas-candidate.md 2.3, 3.2, 12 "Decisions taken during P5"). The ADMIN asks with a v 2 request (cursor);
// the target answers one page of its retained signed ops, the generation they were read from, its op level and, when the store cannot be used, the cause, the floor and
// (damaged) a reset token. `verifyFetchedOps` checks every page again: it is the only way from a read to `reads` (`readsFromFetched`).

const NEXT_RESERVE_BYTES = 24;

export interface PolicyReadPageInput {
  id: string;
  now: number;
  /** The frame cap of the channel minus a margin: no page is cut, the list is paged instead. */
  maxBytes: number;
  /** Mode, counters and the document of the policy line (the document goes on page 0 only). */
  line: Omit<PolicyReadData, 'id' | 'now' | 'ops'>;
  ops: { state: 'ok' | 'old-layout'; opsLevel: number; gen: number; retained: readonly SignedPolicyOp[] };
  cursor: number;
}

/** One page of a usable store: as many ops as fit `maxBytes`, at least one when any remain. Throws, naming the sizes, when even one op cannot fit. */
export function buildPolicyReadPage(input: PolicyReadPageInput): PolicyReadAnswer {
  const retained = [...input.ops.retained].sort((a, b) => (a.body.id < b.body.id ? -1 : a.body.id > b.body.id ? 1 : 0));
  const total = retained.length;
  if (input.cursor > total) {
    throw new Error(`cursor ${input.cursor} is beyond the ${total} retained restrictions of this machine: ask for the first page again (cursor 0)`);
  }
  const { document, ...line } = input.line;
  const header = (page: SignedPolicyOp[], next?: number): PolicyReadData => ({
    id: input.id,
    now: input.now,
    ...line,
    ...(input.cursor === 0 && document !== undefined ? { document } : {}),
    ops: { state: input.ops.state, opsLevel: input.ops.opsLevel, gen: input.ops.gen, total, cursor: input.cursor, retained: page, ...(next === undefined ? {} : { next }) },
  });
  const fixed = Buffer.byteLength(JSON.stringify(buildPolicyReadAnswer(header([]), Number.MAX_SAFE_INTEGER)));
  const page: SignedPolicyOp[] = [];
  let size = fixed;
  for (let i = input.cursor; i < total; i++) {
    const op = retained[i] as SignedPolicyOp;
    const add = Buffer.byteLength(JSON.stringify(op)) + (page.length === 0 ? 0 : 1);
    if (size + add + NEXT_RESERVE_BYTES > input.maxBytes) {
      if (page.length === 0) {
        throw new Error(`the answer does not fit the frame limit of ${input.maxBytes} bytes (the policy and one restriction need ${size + add} bytes): remove entries from the policy of this machine`);
      }
      break;
    }
    page.push(op);
    size += add;
  }
  const end = input.cursor + page.length;
  return buildPolicyReadAnswer(header(page, end < total ? end : undefined), input.maxBytes);
}

export interface PolicyReadUnusableInput {
  id: string;
  now: number;
  mode: PolicyMode;
  state: Exclude<PolicyReadOps['state'], 'ok' | 'old-layout'>;
  opsLevel: number;
  floor: number;
  /** Cause and fix, as the loader says it. Bounded printable ASCII. */
  message: string;
  reset?: { token: string; fileDigest: string; resetBase: number };
}

/** The answer of a target whose store cannot be used: version 0, no document, the floor, the cause and the fix, and (damaged) the reset token. */
export function buildPolicyReadUnusable(input: PolicyReadUnusableInput, maxBytes: number): PolicyReadAnswer {
  if (input.reset !== undefined && input.state !== 'damaged') {
    throw new Error(`a reset token only comes with a damaged store (this one is ${input.state})`);
  }
  return buildPolicyReadAnswer(
    {
      id: input.id,
      now: input.now,
      mode: input.mode,
      version: 0,
      highestSeen: input.floor,
      ops: { state: input.state, opsLevel: input.opsLevel, gen: 0, total: 0, cursor: 0, retained: [], floor: input.floor, message: printable(input.message, 1000), ...(input.reset === undefined ? {} : { reset: input.reset }) },
    },
    maxBytes,
  );
}

export interface FetchedOpsContext {
  /** The pinned admin public key of THIS machine. */
  adminPublicKey: string;
  targetUuid: string;
  targetName: string;
}

export type FetchedOpsFailure = 'ops-inconsistent' | 'ops-invalid';
export type FetchedOps =
  | { ok: true; state: 'ok' | 'old-layout'; opsLevel: number; gen: number; /** All retained ops of the target, ascending by id, each verified. */ retained: SignedPolicyOp[] }
  | { ok: false; reason: FetchedOpsFailure; cause: string; fix: string; message: string };

/**
 * Every page of ONE read, checked again by the admin: contiguous cursors from 0, one generation, one total, the same counters; every op carries a valid signature of the
 * pinned key for this target; ids unique and ascending. Pure. A failure carries the cause and the next step, and nothing was signed.
 */
export function verifyFetchedOps(pages: readonly PolicyReadAnswer[], ctx: FetchedOpsContext): FetchedOps {
  const name = ctx.targetName;
  const fail = (reason: FetchedOpsFailure, cause: string, fix: string): FetchedOps => ({ ok: false, reason, cause, fix, message: `${cause}: ${fix}` });
  const again = `read it again (machine admin policy refresh ${name}). Nothing was signed`;
  const first = pages[0];
  if (first === undefined) {
    return fail('ops-inconsistent', `no answer of ${name} to check`, 'retry. Nothing was signed');
  }
  if (first.ops === undefined) {
    return fail('ops-inconsistent', `${name} did not send its restrictions (the answer is the one of a plain policy read)`, `update ${name} with \`machine cli update\` and ${again}`);
  }
  if (first.ops.state !== 'ok' && first.ops.state !== 'old-layout') {
    return fail('ops-inconsistent', `the policy store of ${name} is ${first.ops.state} (${first.ops.message ?? 'no detail'}): it holds no list of restrictions to read`, 'repair it as the message says. Nothing was signed');
  }
  const state = first.ops.state;
  let expected = 0;
  const retained: SignedPolicyOp[] = [];
  const seen = new Set<string>();
  let previous = '';
  for (const [i, page] of pages.entries()) {
    const ops = page.ops;
    if (ops === undefined || ops.state !== state || ops.gen !== first.ops.gen || ops.total !== first.ops.total || ops.opsLevel !== first.ops.opsLevel || page.version !== first.version || page.highestSeen !== first.highestSeen) {
      return fail('ops-inconsistent', `the policy of ${name} changed while it was read (page ${i + 1} does not match page 1)`, again);
    }
    if (ops.cursor !== expected) {
      return fail('ops-inconsistent', `the pages of ${name} are out of order (page ${i + 1} starts at ${ops.cursor}, expected ${expected})`, again);
    }
    const last = i === pages.length - 1;
    if (last && ops.next !== undefined) {
      return fail('ops-inconsistent', `the read of ${name} is incomplete (page ${i + 1} announces another page)`, again);
    }
    if (!last && ops.next !== ops.cursor + ops.retained.length) {
      return fail('ops-inconsistent', `the pages of ${name} do not continue each other (page ${i + 1})`, again);
    }
    for (const op of ops.retained) {
      const verified = verifyPolicyOp(op, { adminPublicKey: ctx.adminPublicKey, targetUuid: ctx.targetUuid });
      const id = String((op as { body?: { id?: unknown } } | null)?.body?.id ?? '?');
      if (!verified.ok) {
        return fail('ops-invalid', `the restriction ${id} sent by ${name} does not verify (${verified.reason}: ${verified.message})`, `${name} holds a restriction that this admin key did not sign for it, or an altered one: compare \`machine admin key status\` on both machines. Nothing was signed`);
      }
      if (seen.has(id) || id <= previous) {
        return fail('ops-inconsistent', `${name} sent the restriction ${id} twice or out of order`, again);
      }
      seen.add(id);
      previous = id;
      retained.push(op);
    }
    expected += ops.retained.length;
  }
  if (expected !== first.ops.total) {
    return fail('ops-inconsistent', `${name} announced ${first.ops.total} restrictions but ${expected} arrived`, again);
  }
  return { ok: true, state, opsLevel: first.ops.opsLevel, gen: first.ops.gen, retained };
}

/** The ONLY bridge from a read to `reads` (2.3 "Attestation"): the retained ops of a VERIFIED, complete read. Undefined: nothing retained, nothing to name. */
export function readsFromFetched(fetched: Extract<FetchedOps, { ok: true }>, options: { maxIds?: number } = {}): BuiltReads | undefined {
  return buildReads({ retained: fetched.retained, ...(options.maxIds === undefined ? {} : { maxIds: options.maxIds }) });
}
