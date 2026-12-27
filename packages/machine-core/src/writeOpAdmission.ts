import type { PolicyMode } from './policy.js';
import { POLICY_OP_ALLOW_VERSION, checkPolicyOpAdmission, policyOpWrites, verifyPolicyOp, type PolicyOpBody, type PolicyOpFailure } from './policyOp.js';
import type { FoldWrite, RefusalReason } from './convergentFold.js';

// MACH-239 step 1, the pure part of the admission of a format 2 op (convergent-policy-model.md 7 and 13). It reads only the document and `now`, never the store:
// the same op is admitted or refused the same way on any machine at the same time. What needs the store (duplicate, id-conflict, shadowed, store-full) is decided
// by the caller on top of this (machine-cli writeAdmit.ts). No I/O, no clock read.

export type WriteOpRefusal = PolicyOpFailure | RefusalReason;

export type WritePlan =
  | { ok: true; body: PolicyOpBody; writes: FoldWrite[] }
  /** `refused`: a verdict on the document, acknowledged and deleted at the relay. The message names cause and fix. */
  | { ok: false; status: 'refused'; reason: WriteOpRefusal; message: string; /** Present once the signature verified: the id is the admin's, so it may be recorded (a forged op never is). */ id?: string };

export interface WritePlanContext {
  /** The pinned admin public key of this machine. */
  adminPublicKey: string;
  targetUuid: string;
  /** Epoch seconds. */
  now: number;
  mode?: PolicyMode;
}

export function planWriteOp(signed: unknown, ctx: WritePlanContext): WritePlan {
  const verified = verifyPolicyOp(signed, { adminPublicKey: ctx.adminPublicKey, targetUuid: ctx.targetUuid, acceptWrites: true, ...(ctx.mode === undefined ? {} : { mode: ctx.mode }) });
  if (!verified.ok) {
    return { ok: false, status: 'refused', reason: verified.reason, message: verified.message };
  }
  const body = verified.body;
  if (body.v !== POLICY_OP_ALLOW_VERSION) {
    return { ok: false, status: 'refused', reason: 'malformed', id: body.id, message: `policy-op ${body.id}: this is a format 1 op (restrictions only), not an allow write: it is admitted by the restriction store, not here` };
  }
  const refusal = checkPolicyOpAdmission(body, ctx.now);
  if (refusal !== undefined) {
    return { ok: false, status: 'refused', reason: refusal.reason, id: body.id, message: `policy-op: ${refusal.cause}: ${refusal.fix}` };
  }
  return { ok: true, body, writes: policyOpWrites(body) };
}
