import { canonicalize, type Json } from './canonical.js';
import { NOT_YET_VALID_LEEWAY_SECONDS, TIME_SYNC_FIX, formatDuration } from './clockSkew.js';
import { DOCUMENT_SKEW_SECONDS } from './document.js';
import { applyPolicy, type ApplyPolicyContext, type PolicyBody, type PolicyFailure, type SignedPolicy } from './policy.js';
import { foldRestrictions, type OpEffect } from './policyFold.js';
import { policyOpDigest, verifyPolicyOp, type PolicyOpFailure, type SignedPolicyOp } from './policyOp.js';
import { MAX_RESETS_CONSUMED, checkReads, emptyOpStore, retainedOps, type CoveredId, type OpStore } from './policyReads.js';

export { emptyOpStore, retainedOps, type CoveredId, type OpStore };

// Admission of a restriction op and installation of a whole policy against the retained ops (policy-deltas-candidate.md 2.3, 2.6). PURE: the store is a
// value in, a new value out; the caller (the daemon, the CLI: packages 2 to 4) persists it with `commitGeneration`. Nothing here reads a clock: `now` is given.

/** Retained ops: a `[warn]` from this count (the status asks for a whole policy that reads them), and no more admitted from this count. */
export const OP_SOFT_CAP = 64;
export const OP_HARD_CAP = 256;
/** Covered ids kept (each leaves at its `until`). */
export const COVERED_CAP = 4096;

export interface StoreCaps {
  soft?: number;
  hard?: number;
  covered?: number;
}

export type AdmissionStatus = 'admitted' | 'duplicate' | 'covered' | 'refused' | 'deferred';
export type AdmissionReason = PolicyOpFailure | 'expired' | 'id-conflict' | 'fold-invalid' | 'not-yet-valid' | 'store-full' | 'deny-list-full';

export interface Admission {
  status: AdmissionStatus;
  reason?: AdmissionReason;
  /** The relay copy may be deleted: everything but `deferred` (2.6). */
  ack: boolean;
  /** Cause and fix. */
  message: string;
  /** The store after this admission (the same value when nothing changed). */
  store: OpStore;
  warnings: string[];
  /** `admitted` only: what each item did to the base layer (status text). */
  effects?: OpEffect[];
}

export interface OpAdmissionContext {
  adminPublicKey: string;
  targetUuid: string;
  now: number;
  mode?: 'admin' | 'local';
  caps?: StoreCaps;
}

const sameOrder = (a: SignedPolicyOp, b: SignedPolicyOp): number => (a.body.id < b.body.id ? -1 : a.body.id > b.body.id ? 1 : 0);

/**
 * Admission outcome of ONE op (2.6). Order: signature and shape, then identity (duplicate, covered, id-conflict, which beat the window: an acknowledged
 * duplicate must never turn into a refusal), then the window, the caps, and fold-and-assert BEFORE anything is kept. A restriction that is merely held
 * (`deferred`) is never lost: it stays on the relay until the cause is cured or its window ends.
 */
export function admitOp(store: OpStore, signed: unknown, ctx: OpAdmissionContext): Admission {
  const warnings: string[] = [];
  const done = (status: AdmissionStatus, message: string, reason?: AdmissionReason, extra: Partial<Admission> = {}): Admission => ({
    status,
    ...(reason === undefined ? {} : { reason }),
    ack: status !== 'deferred',
    message,
    store,
    warnings,
    ...extra,
  });
  const verified = verifyPolicyOp(signed, { adminPublicKey: ctx.adminPublicKey, targetUuid: ctx.targetUuid, ...(ctx.mode === undefined ? {} : { mode: ctx.mode }) });
  if (!verified.ok) {
    return done('refused', verified.message, verified.reason);
  }
  const op = signed as SignedPolicyOp;
  const body = verified.body;
  const digest = policyOpDigest(op);

  const conflict = (): Admission =>
    done('refused', `policy-op: id ${body.id} is already used by another restriction on this machine: ids are never reused; sign the restriction again (a new op gets a new id)`, 'id-conflict');
  const held = store.ops.find((o) => o.body.id === body.id);
  if (held !== undefined) {
    return policyOpDigest(held) === digest ? done('duplicate', `restriction ${body.id} is already held`) : conflict();
  }
  const covered = store.covered.find((c) => c.id === body.id);
  if (covered !== undefined) {
    return covered.digest === digest ? done('covered', `restriction ${body.id} was read by a whole policy: nothing to do`) : conflict();
  }
  if (store.base?.body.reads?.ids.includes(body.id)) {
    return done('covered', `restriction ${body.id} was read by the installed policy: nothing to do`);
  }

  if (ctx.now > body.notAfter) {
    return done('refused', `policy-op: the restriction could be applied until ${new Date(body.notAfter * 1000).toISOString()}: sign it again (a new op with a new window)`, 'expired');
  }
  if (ctx.now + NOT_YET_VALID_LEEWAY_SECONDS < body.notBefore) {
    return done(
      'deferred',
      `policy-op: the restriction can be applied from ${new Date(body.notBefore * 1000).toISOString()}, but this machine's clock reads ${new Date(ctx.now * 1000).toISOString()}, ${formatDuration(body.notBefore - ctx.now)} earlier (up to ${NOT_YET_VALID_LEEWAY_SECONDS} s is tolerated): fix the time sync of this machine or of the admin machine (${TIME_SYNC_FIX}); it stays queued`,
      'not-yet-valid',
    );
  }

  const retained = retainedOps(store);
  const soft = ctx.caps?.soft ?? OP_SOFT_CAP;
  const hard = ctx.caps?.hard ?? OP_HARD_CAP;
  if (retained.length >= hard) {
    return done('deferred', `this machine already retains ${retained.length} restrictions (limit ${hard}): sign a whole policy that reads them (machine admin policy refresh <machine>, then any allow or block); this one stays queued until then`, 'store-full');
  }

  // Fold and assert BEFORE keeping: an unloadable state is never written (2.4). The item alone first: an invalid item is refused whatever the state.
  const alone = foldRestrictions(null, [{ body }], { target: ctx.targetUuid, adminKeyId: body.adminKeyId, now: ctx.now });
  if (!alone.ok) {
    return done('refused', alone.message, 'fold-invalid');
  }
  const next = [...store.ops, op].sort(sameOrder);
  const folded = foldRestrictions(store.base?.body ?? null, [...retained, op], { target: ctx.targetUuid, adminKeyId: body.adminKeyId, now: ctx.now });
  if (!folded.ok) {
    return done('deferred', folded.message, folded.reason);
  }

  if (retained.length + 1 >= soft) {
    warnings.push(`[warn] ${retained.length + 1} restrictions are retained on this machine (soft limit ${soft}, hard limit ${hard}): sign a whole policy that reads them (machine admin policy refresh <machine>)`);
  }
  return {
    status: 'admitted',
    ack: true,
    message: `restriction ${body.id} admitted`,
    store: { ...store, ops: next },
    warnings,
    effects: folded.effects.filter((e) => e.opId === body.id),
  };
}

/** What the target keeps in `policy-store.reset.json` for a pending reset (2.3). */
export interface PendingReset {
  token: string;
  /** sha256 of the bytes of the damaged file the token was issued for. */
  fileDigest: string;
  /** `max(mirror.version, mirror.highestSeen)`: the floor the reset policy is compared against, because a damaged store reveals neither. */
  resetBase: number;
}

export interface ResetContext {
  pending?: PendingReset;
  /** The state of the highest generation file NOW: clean, or damaged with the digest of its bytes. */
  health: { state: 'ok' } | { state: 'damaged'; fileDigest: string };
}

export interface StoreApplyContext extends ApplyPolicyContext {
  reset?: ResetContext;
  caps?: StoreCaps;
}

export type StoreApplyFailure = PolicyFailure | 'reads-unknown' | 'reads-mismatch' | 'deny-list-full' | 'covered-full' | 'fold-invalid' | 'reset-not-needed' | 'reset-stale';

export type StoreApply =
  | {
      ok: true;
      kind: 'installed' | 'already-installed';
      store: OpStore;
      /** The effective state: the new base with the retained ops on top. */
      effective: { body: PolicyBody; effects: OpEffect[]; denyCount: number };
      /** Ids of the retained ops this policy dropped (now covered). */
      dropped: string[];
      /** Retained ops that keep an entry out of force or a block in force on top of this policy because it had not read them. */
      heldBack: OpEffect[];
      warnings: string[];
    }
  | { ok: false; reason: StoreApplyFailure; message: string };

const fail = (reason: StoreApplyFailure, message: string): StoreApply => ({ ok: false, reason, message });

/**
 * Install a whole policy on a store with retained ops (2.3): the usual checks of `applyPolicy` (compare-and-set against the EFFECTIVE version, the floor), then
 * the `reads` (named retained ops are dropped and become covered; any other id is refused), the cap of covered ids, and fold-and-assert of the result (the
 * deny cap counts the folded list). A policy identical to the installed base is `already-installed` (a re-send after a crash). A policy that carries `resets`
 * is judged against the reset base and the damaged file digest, BEFORE the compare-and-set (a store that cannot be read has no version to compare).
 */
export function applyPolicyToStore(store: OpStore, signed: SignedPolicy, ctx: StoreApplyContext): StoreApply {
  const alreadyCtx = { target: ctx.targetUuid, adminKeyId: store.base?.body.adminKeyId ?? '', now: ctx.now };
  if (store.base !== null && typeof signed === 'object' && signed !== null && signed.signature === store.base.signature && sameJson(signed.body, store.base.body)) {
    const folded = foldRestrictions(store.base.body, retainedOps(store), alreadyCtx);
    if (!folded.ok) {
      return fail(folded.reason, folded.message);
    }
    return { ok: true, kind: 'already-installed', store, effective: folded, dropped: [], heldBack: [], warnings: [] };
  }

  const resets = typeof signed === 'object' && signed !== null && typeof signed.body === 'object' && signed.body !== null ? (signed.body as { resets?: unknown }).resets : undefined;
  const isReset = typeof resets === 'string';
  const state = isReset ? { version: signed.body.baseVersion, highestSeen: signed.body.version - 1 } : { version: store.version, highestSeen: store.highestSeen };
  const applied = applyPolicy(state, signed, ctx);
  if (!applied.ok) {
    return fail(applied.reason, applied.message);
  }
  const body = applied.body;

  if (isReset) {
    return applyReset(store, signed, body, ctx);
  }

  let named: SignedPolicyOp[] = [];
  if (body.reads !== undefined) {
    const checked = checkReads(body.reads, store);
    if (!checked.ok) {
      return fail(checked.reason, checked.message);
    }
    named = checked.named;
  }
  const namedIds = new Set(named.map((o) => o.body.id));
  const remaining = retainedOps(store).filter((o) => !namedIds.has(o.body.id));
  const keptCovered = store.covered.filter((c) => c.until >= ctx.now);
  const covered: CoveredId[] = [...keptCovered, ...named.map((o) => ({ id: o.body.id, digest: policyOpDigest(o), until: o.body.notAfter + DOCUMENT_SKEW_SECONDS }))];
  const coveredCap = ctx.caps?.covered ?? COVERED_CAP;
  if (covered.length > coveredCap) {
    const oldest = Math.min(...keptCovered.map((c) => c.until));
    return fail(
      'covered-full',
      `this machine remembers ${keptCovered.length} read restrictions (limit ${coveredCap}) and this policy would add ${named.length}: the oldest is forgotten at ${new Date(oldest * 1000).toISOString()}: sign this policy again after that date, or read fewer restrictions`,
    );
  }
  const folded = foldRestrictions(body, remaining, { target: ctx.targetUuid, adminKeyId: body.adminKeyId, now: ctx.now });
  if (!folded.ok) {
    return fail(
      folded.reason,
      folded.reason === 'deny-list-full'
        ? `policy refused: with the blocks it did not read the deny list would hold ${folded.denyCount ?? '?'} entries (limit 50): ${folded.message}`
        : `policy refused: ${folded.message}`,
    );
  }
  const heldBack = folded.effects.filter((e) => e.removed > 0 || e.added > 0);
  const warnings: string[] = [];
  if (heldBack.length > 0) {
    const byId = new Map(remaining.map((o) => [o.body.id, o.body] as const));
    const labels = heldBack.map((e) => {
      const item = byId.get(e.opId)?.items[e.index];
      return `${e.action === 'remove' ? 'removed' : 'blocked'} ${item === undefined ? '?' : `${item.shell} "${item.expanded}"`} (op ${e.opId})`;
    });
    warnings.push(`${heldBack.length} entries are not in force: ${labels.join('; ')}, which this policy had not read: read again (machine admin policy refresh <machine>) and sign with them to lift them`);
  }
  return {
    ok: true,
    kind: 'installed',
    store: { ...store, base: signed, version: body.version, highestSeen: Math.max(store.highestSeen, body.version), ops: remaining, covered },
    effective: folded,
    dropped: named.map((o) => o.body.id),
    heldBack,
    warnings,
  };
}

function applyReset(store: OpStore, signed: SignedPolicy, body: PolicyBody, ctx: StoreApplyContext): StoreApply {
  const token = body.resets as string;
  const reset = ctx.reset;
  if (reset === undefined || reset.health.state === 'ok') {
    return fail('reset-not-needed', 'reset refused: the policy store of this machine verifies clean now, so there is nothing to reset: read the policy of this machine (machine admin policy refresh <machine>) and sign a normal policy');
  }
  const pending = reset.pending;
  const stale = (why: string): StoreApply => fail('reset-stale', `reset refused: ${why}: ask this machine for a new reset token (machine admin policy refresh <machine>) and sign again`);
  if (pending === undefined) {
    return stale('this machine holds no pending reset');
  }
  if (pending.token !== token) {
    return stale('the token of this policy is not the pending one');
  }
  if (store.resetsConsumed.includes(token)) {
    return stale('this token was already used');
  }
  if (pending.fileDigest !== reset.health.fileDigest) {
    return stale('the damaged file changed since the token was issued');
  }
  if (body.baseVersion !== pending.resetBase) {
    return fail('stale-base', `policy changed, reload: a reset is edited from version ${pending.resetBase} (the highest version this machine ever saw), the document was edited from version ${body.baseVersion}`);
  }
  const folded = foldRestrictions(body, [], { target: ctx.targetUuid, adminKeyId: body.adminKeyId, now: ctx.now });
  if (!folded.ok) {
    return fail(folded.reason, `policy refused: ${folded.message}`);
  }
  return {
    ok: true,
    kind: 'installed',
    store: {
      ...store,
      base: signed,
      version: body.version,
      highestSeen: Math.max(store.highestSeen, pending.resetBase, body.version),
      ops: [],
      covered: store.covered.filter((c) => c.until >= ctx.now),
      resetsConsumed: [...store.resetsConsumed, token].slice(-MAX_RESETS_CONSUMED),
    },
    effective: folded,
    dropped: [],
    heldBack: [],
    warnings: [`this reset drops every retained restriction of this machine (${retainedOps(store).length} known) without reading them`],
  };
}

const sameJson = (a: unknown, b: unknown): boolean => canonicalize(a as Json) === canonicalize(b as Json);

