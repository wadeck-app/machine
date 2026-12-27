import { describe, expect, it } from 'vitest';
import { generateSigningKeyPair, keyId } from './keys.js';
import { SKEW_SECONDS } from './convergentFold.js';
import { buildPolicyOp, signPolicyOp, type OpItem, type PolicyOpBody, type SignedPolicyOp } from './policyOp.js';
import { planWriteOp } from './writeOpAdmission.js';

// Step 1 of MACH-239, pure part: what a target decides about a format 2 op from the document and its clock alone (never the store).

const NOW = 1_800_000_000;
const TARGET = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const SIGNER = '33333333-3333-4333-8333-333333333333';
const admin = generateSigningKeyPair();
const KEY = keyId(admin.publicKey);

const allow = (text: string): OpItem => ({ list: 'defaults', shell: 'sh', text, action: 'put', expanded: text });
const sign = (over: Partial<PolicyOpBody> = {}, items: OpItem[] = [allow('uptime')], at = NOW): SignedPolicyOp =>
  signPolicyOp({ ...buildPolicyOp({ target: TARGET, adminKeyId: KEY, signer: SIGNER, now: at, items }), ...over }, admin.privateKeyPkcs8, { allowWrites: true });
const ctx = { adminPublicKey: admin.publicKey, targetUuid: TARGET, now: NOW };

describe('planWriteOp', () => {
  it('admits a signed format 2 op and returns its writes (at = issuedAt, wid = id)', () => {
    const op = sign();
    const plan = planWriteOp(op, ctx);
    expect(plan.ok).toBe(true);
    if (!plan.ok) {
      return;
    }
    expect(plan.writes).toHaveLength(1);
    expect(plan.writes[0]).toMatchObject({ kind: 'put', at: NOW, wid: op.body.id });
  });

  it('a date up to 120 s ahead is admitted, 121 s ahead is REFUSED clock-ahead with cause and fix (never deferred)', () => {
    expect(planWriteOp(sign({}, [allow('a')], NOW + SKEW_SECONDS), ctx).ok).toBe(true);
    const late = planWriteOp(sign({}, [allow('a')], NOW + SKEW_SECONDS + 1), ctx);
    expect(late).toMatchObject({ ok: false, status: 'refused', reason: 'clock-ahead' });
    if (!late.ok) {
      expect(late.message).toMatch(/ahead.*fix the clock/s);
    }
  });

  it('a notBefore more than 120 s ahead is refused clock-ahead even when issuedAt is fine', () => {
    const plan = planWriteOp(sign({ notBefore: NOW + 500, notAfter: NOW + 900 }), ctx);
    expect(plan).toMatchObject({ ok: false, status: 'refused', reason: 'clock-ahead' });
  });

  it('an expired op is refused expired and says to sign again', () => {
    const plan = planWriteOp(sign(), { ...ctx, now: NOW + 4 * 86_400 });
    expect(plan).toMatchObject({ ok: false, status: 'refused', reason: 'expired' });
    if (!plan.ok) {
      expect(plan.message).toMatch(/sign it again/);
    }
  });

  it('a window above 30 days is refused (the signed body is malformed for this reader), naming the field', () => {
    const body = { ...buildPolicyOp({ target: TARGET, adminKeyId: KEY, signer: SIGNER, now: NOW, items: [allow('a')] }), notAfter: NOW + 31 * 86_400 };
    const plan = planWriteOp({ body, signature: 'x'.repeat(86) }, ctx);
    expect(plan).toMatchObject({ ok: false, status: 'refused', reason: 'malformed' });
    if (!plan.ok) {
      expect(plan.message).toMatch(/30 days/);
    }
  });

  it('refuses another target, another admin key and a changed body, with the verifier reason', () => {
    expect(planWriteOp(sign(), { ...ctx, targetUuid: OTHER })).toMatchObject({ ok: false, reason: 'wrong-target' });
    expect(planWriteOp(sign(), { ...ctx, adminPublicKey: generateSigningKeyPair().publicKey })).toMatchObject({ ok: false, reason: 'wrong-admin-key' });
    const op = sign();
    expect(planWriteOp({ ...op, body: { ...op.body, signer: OTHER } }, ctx)).toMatchObject({ ok: false, reason: 'bad-signature' });
  });

  it('a machine that manages its own list takes no op (wrong-mode)', () => {
    expect(planWriteOp(sign(), { ...ctx, mode: 'local' })).toMatchObject({ ok: false, status: 'refused', reason: 'wrong-mode' });
  });

  it('a restriction-only op (format 1) is not a write op: refused with the path to use', () => {
    const op = signPolicyOp(buildPolicyOp({ target: TARGET, adminKeyId: KEY, signer: SIGNER, now: NOW, items: [{ list: 'deny', shell: 'sh', text: 'reboot', action: 'put', expanded: 'reboot' }] }), admin.privateKeyPkcs8);
    const plan = planWriteOp(op, ctx);
    expect(plan).toMatchObject({ ok: false, status: 'refused', reason: 'malformed' });
    if (!plan.ok) {
      expect(plan.message).toMatch(/format 1/);
    }
  });

  it('is pure: the same input gives the same answer and the input is not changed', () => {
    const op = sign();
    const before = JSON.stringify(op);
    expect(JSON.stringify(planWriteOp(op, ctx))).toBe(JSON.stringify(planWriteOp(op, ctx)));
    expect(JSON.stringify(op)).toBe(before);
  });
});
