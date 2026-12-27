import { createHash } from 'node:crypto';
import { MAX_READ_IDS, type PolicyReads, type SignedPolicy } from './policy.js';
import { policyOpDigest, type SignedPolicyOp } from './policyOp.js';

// `reads` (policy-deltas-candidate.md 2.3): what a whole policy says about the retained restriction ops of its target, and the pure data model of the op
// part of the store. No I/O: the store is a VALUE that the caller reads from and writes to disk (package 2 and 3).

/** An op id that a whole policy named: kept, with the digest of the op it named, until its window and the envelope skew are over. */
export interface CoveredId {
  id: string;
  digest: string;
  /** Epoch seconds: `op.notAfter` + 30 s (`DOCUMENT_SKEW_SECONDS`). After it the op can no longer be admitted (expired), so the id is forgotten. */
  until: number;
}

/**
 * The op side of the generation store of a target in store mode (2.5). `version` and `highestSeen` are the EFFECTIVE base version and the floor: the caller
 * passes the maximum of the store and the mirror as `highestSeen` (2.5 "Mirror and floor").
 */
export interface OpStore {
  /** The last whole policy (verified by the loader), or null: nothing is allowed (2.10). */
  base: SignedPolicy | null;
  version: number;
  highestSeen: number;
  /** Verified signed ops, sorted by id. Some may be listed in `covered` or in `base.body.reads`: `retainedOps` is what counts. */
  ops: SignedPolicyOp[];
  covered: CoveredId[];
  /** Reset tokens already used, newest last, at most `MAX_RESETS_CONSUMED`. */
  resetsConsumed: string[];
}

export const MAX_RESETS_CONSUMED = 64;

export const emptyOpStore = (): OpStore => ({ base: null, version: 0, highestSeen: 0, ops: [], covered: [], resetsConsumed: [] });

/** Effective retained set = ops minus covered minus the reads of the base. */
export function retainedOps(store: Pick<OpStore, 'base' | 'ops' | 'covered'>): SignedPolicyOp[] {
  const hidden = new Set<string>([...store.covered.map((c) => c.id), ...(store.base?.body.reads?.ids ?? [])]);
  return store.ops.filter((o) => !hidden.has(o.body.id));
}

/** sha256 (hex) over the sorted `id:digest` lines (joined by a line feed) of the RETAINED ops a policy names. Covered ids are not in it. */
export function readsDigest(pairs: ReadonlyArray<{ id: string; digest: string }>): string {
  const lines = pairs.map((p) => `${p.id}:${p.digest}`).sort();
  return createHash('sha256').update(lines.join('\n'), 'utf8').digest('hex');
}

export interface BuiltReads {
  reads: PolicyReads;
  /** Ids named, sorted. */
  named: string[];
  /** Retained ids that did not fit: they stay retained on top, a later policy reads them. */
  omitted: string[];
}

/**
 * The ONLY builder of `reads`: from the retained ops of a VERIFIED `policy-read` answer (never from the outbox or `op-status`, which are display only) and
 * the covered ids of that answer. Names as many ids as fit `maxIds` (retained first, in id order, then covered ids): partial reads are valid.
 * Undefined when there is nothing to name (a policy then carries no `reads` and no body version 6). The target cannot prove the client read anything:
 * a modified client holding the admin key is outside this control (2.3 "Attestation").
 */
export function buildReads(input: { retained: readonly SignedPolicyOp[]; covered?: readonly string[]; maxIds?: number }): BuiltReads | undefined {
  const max = input.maxIds ?? MAX_READ_IDS;
  const retained = [...input.retained].sort((a, b) => (a.body.id < b.body.id ? -1 : 1));
  const covered = [...new Set(input.covered ?? [])].sort();
  const takenRetained = retained.slice(0, max);
  const takenCovered = covered.slice(0, Math.max(0, max - takenRetained.length));
  const ids = [...takenRetained.map((o) => o.body.id), ...takenCovered].sort();
  if (ids.length === 0) {
    return undefined;
  }
  return {
    reads: { ids, digest: readsDigest(takenRetained.map((o) => ({ id: o.body.id, digest: policyOpDigest(o) }))) },
    named: ids,
    omitted: retained.slice(takenRetained.length).map((o) => o.body.id),
  };
}

export type ReadsCheck =
  | { ok: true; /** Retained ops the policy names (dropped on install). */ named: SignedPolicyOp[]; /** Covered ids it names again (nothing to drop). */ coveredNamed: string[] }
  | { ok: false; reason: 'reads-unknown' | 'reads-mismatch'; message: string };

/**
 * Apply-side check: every named id is retained or covered (else `reads-unknown`: there is no legitimate producer), and the aggregate digest recomputed from
 * the retained ops matches (else `reads-mismatch`: the policy was built on another set of ops).
 */
export function checkReads(reads: PolicyReads, store: Pick<OpStore, 'base' | 'ops' | 'covered'>): ReadsCheck {
  const retained = new Map(retainedOps(store).map((o) => [o.body.id, o] as const));
  const covered = new Set(store.covered.map((c) => c.id));
  const named: SignedPolicyOp[] = [];
  const coveredNamed: string[] = [];
  const unknown: string[] = [];
  for (const id of reads.ids) {
    const op = retained.get(id);
    if (op !== undefined) {
      named.push(op);
    } else if (covered.has(id)) {
      coveredNamed.push(id);
    } else {
      unknown.push(id);
    }
  }
  if (unknown.length > 0) {
    return {
      ok: false,
      reason: 'reads-unknown',
      message: `policy reads ${unknown.length} op id(s) this machine never held (${unknown.slice(0, 3).join(', ')}${unknown.length > 3 ? ', ...' : ''}): the policy was not built from a read of this machine; read it (machine admin policy refresh <machine>) and sign again`,
    };
  }
  const expected = readsDigest(named.map((o) => ({ id: o.body.id, digest: policyOpDigest(o) })));
  if (expected !== reads.digest) {
    return { ok: false, reason: 'reads-mismatch', message: 'policy reads a set of restrictions that differs from the ones this machine retains (the digest does not match): read again (machine admin policy refresh <machine>) and sign again' };
  }
  return { ok: true, named, coveredNamed };
}
