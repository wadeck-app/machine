import { describe, expect, it } from 'vitest';
import { generateSigningKeyPair, keyId } from './keys.js';
import { POLICY_DOMAIN, type PolicyBody } from './policy.js';
import {
  OP_DEFAULT_WINDOW_SECONDS,
  OP_MAX_ITEMS,
  OP_MAX_WINDOW_SECONDS,
  POLICY_OP_DOMAIN,
  POLICY_OP_LEVEL,
  assertPolicyOpBody,
  buildPolicyOp,
  newOpId,
  policyOpDigest,
  signPolicyOp,
  verifyPolicyOp,
  type OpItem,
  type PolicyOpBody,
} from './policyOp.js';
import { signDocument, verifyDocument } from './signed.js';

// The signed restriction op (policy-deltas-candidate.md 2.1): one signed batch of restrictions for one target, valid in a window, no base version.

const NOW = 1_800_000_000;
const TARGET = '11111111-1111-4111-8111-111111111111';
const SIGNER = '33333333-3333-4333-8333-333333333333';
const PEER = '22222222-2222-4222-8222-222222222222';

const admin = generateSigningKeyPair();
const KEY = keyId(admin.publicKey);

const removeItem = (text: string, over: Partial<OpItem> = {}): OpItem => ({ list: 'defaults', shell: 'sh', text, action: 'remove', expanded: text, ...over });
const blockItem = (text: string, over: Partial<OpItem> = {}): OpItem => ({ list: 'deny', shell: 'sh', text, action: 'put', expanded: text, ...over });

const mk = (items: OpItem[] = [removeItem('uptime')], over: Partial<PolicyOpBody> = {}): PolicyOpBody => ({ ...buildPolicyOp({ target: TARGET, adminKeyId: KEY, signer: SIGNER, now: NOW, items }), ...over });
const ctx = (over: Record<string, unknown> = {}) => ({ adminPublicKey: admin.publicKey, targetUuid: TARGET, ...over });

describe('policy-op: build', () => {
  it('constants: own domain, level 1, 3 day default window, 30 day maximum, 32 items', () => {
    expect(POLICY_OP_DOMAIN).toBe('machine/policy-op/v1');
    expect(POLICY_OP_DOMAIN).not.toBe(POLICY_DOMAIN);
    expect(POLICY_OP_LEVEL).toBe(1);
    expect(OP_DEFAULT_WINDOW_SECONDS).toBe(3 * 86_400);
    expect(OP_MAX_WINDOW_SECONDS).toBe(30 * 86_400);
    expect(OP_MAX_ITEMS).toBe(32);
  });

  it('draws a fresh 128-bit id (22 base64url characters) at every build and never reuses one', () => {
    const ids = new Set(Array.from({ length: 50 }, () => newOpId()));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const a = buildPolicyOp({ target: TARGET, adminKeyId: KEY, signer: SIGNER, now: NOW, items: [removeItem('uptime')] });
    const b = buildPolicyOp({ target: TARGET, adminKeyId: KEY, signer: SIGNER, now: NOW, items: [removeItem('uptime')] });
    expect(a.id).not.toBe(b.id);
  });

  it('opens a 3 day window at now by default, and a longer one only up to 30 days', () => {
    const b = buildPolicyOp({ target: TARGET, adminKeyId: KEY, signer: SIGNER, now: NOW, items: [removeItem('uptime')] });
    expect(b).toMatchObject({ v: 1, level: 1, issuedAt: NOW, notBefore: NOW, notAfter: NOW + 3 * 86_400 });
    const long = buildPolicyOp({ target: TARGET, adminKeyId: KEY, signer: SIGNER, now: NOW, items: [removeItem('uptime')], windowSeconds: 10 * 86_400 });
    expect(long.notAfter).toBe(NOW + 10 * 86_400);
    expect(() => buildPolicyOp({ target: TARGET, adminKeyId: KEY, signer: SIGNER, now: NOW, items: [removeItem('uptime')], windowSeconds: 31 * 86_400 })).toThrow(/at most 30 days/);
  });
});

describe('policy-op: signature and verification', () => {
  it('a signed op verifies for its target with the pinned admin key', () => {
    const signed = signPolicyOp(mk(), admin.privateKeyPkcs8);
    expect(verifyPolicyOp(signed, ctx())).toMatchObject({ ok: true, body: { target: TARGET } });
  });

  it('is refused when signed by another key, with the cause and the fix', () => {
    const other = generateSigningKeyPair();
    const signed = signPolicyOp(mk(), other.privateKeyPkcs8);
    const r = verifyPolicyOp(signed, ctx());
    expect(r).toMatchObject({ ok: false, reason: 'bad-signature' });
    expect(r.ok ? '' : r.message).toMatch(/admin key/);
  });

  it('is refused when the body names another admin key id than the pinned one (wrong-admin-key)', () => {
    const other = generateSigningKeyPair();
    const signed = signPolicyOp(mk([removeItem('uptime')], { adminKeyId: keyId(other.publicKey) }), other.privateKeyPkcs8);
    expect(verifyPolicyOp(signed, ctx())).toMatchObject({ ok: false, reason: 'wrong-admin-key' });
  });

  it('is refused when altered after signing', () => {
    const signed = signPolicyOp(mk(), admin.privateKeyPkcs8);
    const altered = { ...signed, body: { ...signed.body, items: [removeItem('reboot')] } };
    expect(verifyPolicyOp(altered, ctx())).toMatchObject({ ok: false, reason: 'bad-signature' });
  });

  it('is refused for another target', () => {
    const signed = signPolicyOp(mk(), admin.privateKeyPkcs8);
    expect(verifyPolicyOp(signed, ctx({ targetUuid: '44444444-4444-4444-8444-444444444444' }))).toMatchObject({ ok: false, reason: 'wrong-target' });
  });

  it('is refused with wrong-mode on a machine that manages its own list, and with invalid-admin-key without a pin', () => {
    const signed = signPolicyOp(mk(), admin.privateKeyPkcs8);
    expect(verifyPolicyOp(signed, ctx({ mode: 'local' }))).toMatchObject({ ok: false, reason: 'wrong-mode' });
    expect(verifyPolicyOp(signed, ctx({ adminPublicKey: 'not a key' }))).toMatchObject({ ok: false, reason: 'invalid-admin-key' });
  });

  it('a level above this build is unknown-level with the update hint, not malformed', () => {
    const signed = signPolicyOp(mk(), admin.privateKeyPkcs8);
    const future = { body: { ...signed.body, level: 2, extra: true }, signature: signed.signature };
    const r = verifyPolicyOp(future, ctx());
    expect(r).toMatchObject({ ok: false, reason: 'unknown-level' });
    expect(r.ok ? '' : r.message).toMatch(/machine cli update/);
  });

  it('is malformed with the field named: extra field, missing signature, not an object', () => {
    const signed = signPolicyOp(mk(), admin.privateKeyPkcs8);
    expect(verifyPolicyOp({ body: { ...signed.body, surprise: 1 }, signature: signed.signature }, ctx())).toMatchObject({ ok: false, reason: 'malformed', message: expect.stringContaining('surprise') });
    expect(verifyPolicyOp({ body: signed.body }, ctx())).toMatchObject({ ok: false, reason: 'malformed' });
    expect(verifyPolicyOp('x', ctx())).toMatchObject({ ok: false, reason: 'malformed' });
    expect(verifyPolicyOp(null, ctx())).toMatchObject({ ok: false, reason: 'malformed' });
  });

  it('does not look at the window: an op past its notAfter still verifies (re-verified at every load)', () => {
    const signed = signPolicyOp(mk(), admin.privateKeyPkcs8);
    expect(verifyPolicyOp(signed, ctx({ now: NOW + 100 * 86_400 }))).toMatchObject({ ok: true });
  });

  it('domain separation (T-176): a signature of the policy domain never verifies as an op, and the reverse', () => {
    const body = mk();
    const asPolicy = { body, signature: signDocument(POLICY_DOMAIN, body as never, admin.privateKeyPkcs8) };
    expect(verifyPolicyOp(asPolicy, ctx())).toMatchObject({ ok: false, reason: 'bad-signature' });
    const op = signPolicyOp(body, admin.privateKeyPkcs8);
    expect(verifyDocument(POLICY_DOMAIN, body as never, admin.publicKey, op.signature)).toBe(false);
    expect(verifyDocument(POLICY_OP_DOMAIN, body as never, admin.publicKey, op.signature)).toBe(true);
    // a real policy body signed in the policy domain is not an op either (shape, then signature)
    const policyBody: PolicyBody = { v: 1, target: TARGET, version: 2, baseVersion: 1, adminKeyId: KEY, issuedAt: NOW, notBefore: NOW, notAfter: NOW + 60, defaults: [], peers: {} };
    const signedPolicy = { body: policyBody, signature: signDocument(POLICY_DOMAIN, policyBody as never, admin.privateKeyPkcs8) };
    expect(verifyPolicyOp(signedPolicy, ctx())).toMatchObject({ ok: false, reason: 'malformed' });
  });
});

describe('policy-op: strict body', () => {
  const bad = (items: unknown[], over: Record<string, unknown> = {}) => () => assertPolicyOpBody({ ...mk(), items, ...over });

  it('accepts remove on defaults (scope all or list), on a peer list, and put on deny', () => {
    expect(bad([removeItem('uptime'), removeItem('ls', { scope: 'list' }), removeItem('df', { scope: 'all' }), removeItem('who', { list: `peers.${PEER}` }), blockItem('rm -rf /x')])).not.toThrow();
  });

  it('refuses an unblock (remove on deny) and names the fix: a whole signed policy', () => {
    expect(bad([removeItem('rm -rf /x', { list: 'deny' })])).toThrow(/whole policy.*unblock|unblock.*whole policy/i);
  });

  it('refuses an allow (put outside deny): allows are whole policies', () => {
    expect(bad([blockItem('uptime', { list: 'defaults' })])).toThrow(/whole policy/);
  });

  it('refuses scope anywhere but a remove on defaults, and a bad scope value', () => {
    expect(bad([blockItem('x', { scope: 'all' })])).toThrow(/scope/);
    expect(bad([removeItem('x', { list: `peers.${PEER}`, scope: 'list' })])).toThrow(/scope/);
    expect(bad([removeItem('x', { scope: 'everything' as never })])).toThrow(/scope/);
  });

  it('refuses a bad list, shell, action or text with the item index', () => {
    expect(bad([removeItem('ok'), removeItem('x', { list: 'peers.not-a-uuid' })])).toThrow(/items\[1\].*list/);
    expect(bad([removeItem('x', { list: 'allow' })])).toThrow(/list/);
    expect(bad([removeItem('x', { shell: 'zsh' as never })])).toThrow(/shell/);
    expect(bad([removeItem('x', { action: 'delete' as never })])).toThrow(/action/);
    expect(bad([removeItem('')])).toThrow(/command must not be empty/);
    expect(bad([removeItem('caf\u00e9')])).toThrow(/printable ASCII/);
  });

  it('`expanded` is a plain line: no <@, printable, and equal to `text` when text holds no alias', () => {
    expect(bad([removeItem('<@flow> run', { expanded: 'node f.js run' })])).not.toThrow();
    expect(bad([removeItem('<@flow> run', { expanded: '<@flow> run' })])).toThrow(/expanded.*<@/);
    expect(bad([removeItem('uptime', { expanded: 'uptime -p' })])).toThrow(/holds no alias/);
    expect(bad([blockItem('rm x', { expanded: undefined as never })])).toThrow(/expanded/);
  });

  it('refuses an empty batch, more than 32 items, an unknown item field, and a window above 30 days', () => {
    expect(bad([])).toThrow(/at least one item/);
    expect(bad(Array.from({ length: OP_MAX_ITEMS + 1 }, (_, i) => removeItem(`c${i}`)))).toThrow(/32/);
    expect(bad([{ ...removeItem('x'), reason: 'why' }])).toThrow(/unknown field "reason"/);
    expect(bad([removeItem('x')], { notAfter: NOW + 31 * 86_400 })).toThrow(/30 days/);
    expect(bad([removeItem('x')], { notAfter: NOW - 1 })).toThrow(/notAfter/);
  });

  it('refuses a signed op above 16 KiB, naming the size and the fix', () => {
    const big = Array.from({ length: 10 }, (_, i) => removeItem(`${'x'.repeat(1000)}${i}`));
    const signed = signPolicyOp(mk(big.slice(0, 2)), admin.privateKeyPkcs8);
    expect(verifyPolicyOp(signed, ctx())).toMatchObject({ ok: true });
    const huge = { body: mk(big), signature: signed.signature };
    expect(verifyPolicyOp(huge, ctx())).toMatchObject({ ok: false, reason: 'malformed', message: expect.stringContaining('16 KiB') });
    expect(() => signPolicyOp(mk(big), admin.privateKeyPkcs8)).toThrow(/16 KiB/);
  });

  it('refuses an id that is not 22 base64url characters, and a signer that is not a uuid', () => {
    expect(() => assertPolicyOpBody({ ...mk(), id: 'short' })).toThrow(/id/);
    expect(() => assertPolicyOpBody({ ...mk(), signer: 'yoga6' })).toThrow(/signer/);
  });
});

describe('policy-op: digest', () => {
  it('is the sha256 (hex) of the canonical signed object: stable, and changed by any byte of body or signature', () => {
    const signed = signPolicyOp(mk(), admin.privateKeyPkcs8);
    const d = policyOpDigest(signed);
    expect(d).toMatch(/^[0-9a-f]{64}$/);
    const reordered = { signature: signed.signature, body: Object.fromEntries(Object.entries(signed.body).reverse()) } as never;
    expect(policyOpDigest(reordered)).toBe(d);
    expect(policyOpDigest({ body: signed.body, signature: `${signed.signature.startsWith('A') ? 'B' : 'A'}${signed.signature.slice(1)}` })).not.toBe(d);
    expect(policyOpDigest({ body: { ...signed.body, id: newOpId() }, signature: signed.signature })).not.toBe(d);
  });
});
