import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { canonicalize } from './canonical.js';
import { RETENTION_SECONDS, SKEW_SECONDS, WINDOW_MAX_SECONDS, admitDocument, emptyFoldState, isAllowed } from './convergentFold.js';
import { generateSigningKeyPair, keyId } from './keys.js';
import {
  OP_MAX_WINDOW_SECONDS,
  POLICY_OP_ALLOW_VERSION,
  POLICY_OP_LEVEL,
  POLICY_OP_VERSION,
  assertPolicyOpBody,
  buildPolicyOp,
  checkPolicyOpAdmission,
  isWideningItem,
  policyOpWrites,
  signPolicyOp,
  verifyPolicyOp,
  type OpItem,
  type PolicyOpBody,
} from './policyOp.js';

// MACH-237: the signed policy-op carries ALLOW writes (allow put/remove with limits and input, block, unblock) in body format 2. Format 1 (restrictions only) is
// byte for byte what it was: policyOp.test.ts is the proof and is untouched. (at, wid) of a write = (issuedAt, id) of the op: no byte is added for them.

const NOW = 1_800_000_000;
const TARGET = '11111111-1111-4111-8111-111111111111';
const SIGNER = '33333333-3333-4333-8333-333333333333';
const PEER = '22222222-2222-4222-8222-222222222222';
const WRITES = { allowWrites: true } as const;

const admin = generateSigningKeyPair();
const KEY = keyId(admin.publicKey);

const allow = (text: string, over: Partial<OpItem> = {}): OpItem => ({ list: 'defaults', shell: 'sh', text, action: 'put', expanded: text, ...over });
const unblock = (text: string, over: Partial<OpItem> = {}): OpItem => ({ list: 'deny', shell: 'sh', text, action: 'remove', expanded: text, ...over });
const restrict = (text: string, over: Partial<OpItem> = {}): OpItem => ({ list: 'defaults', shell: 'sh', text, action: 'remove', expanded: text, ...over });
const block = (text: string, over: Partial<OpItem> = {}): OpItem => ({ list: 'deny', shell: 'sh', text, action: 'put', expanded: text, ...over });

const mk = (items: OpItem[], over: Partial<PolicyOpBody> = {}): PolicyOpBody => ({ ...buildPolicyOp({ target: TARGET, adminKeyId: KEY, signer: SIGNER, now: NOW, items, id: 'A'.repeat(22) }), ...over });
const ok = (items: unknown[], over: Record<string, unknown> = {}) => () => assertPolicyOpBody({ ...mk([allow('x')]), items, ...over }, WRITES);

describe('policy-op format 2: build picks the lowest format', () => {
  it('constants: format 1 stays 1, the allow format is 2, the op level is NOT raised (old tests and the capability probe keep their meaning)', () => {
    expect(POLICY_OP_VERSION).toBe(1);
    expect(POLICY_OP_ALLOW_VERSION).toBe(2);
    expect(POLICY_OP_LEVEL).toBe(1);
  });

  it('restrictions only: format 1, exactly as before', () => {
    expect(mk([restrict('uptime'), block('reboot')]).v).toBe(1);
  });

  it.each([
    ['an allow', allow('uptime')],
    ['an allow on a peer list', allow('uptime', { list: `peers.${PEER}` })],
    ['an unblock', unblock('reboot')],
  ])('%s: format 2', (_n, item) => {
    expect(mk([item]).v).toBe(2);
    expect(mk([restrict('x'), item]).v).toBe(2);
  });

  it('isWideningItem: put outside deny, remove on deny', () => {
    expect(isWideningItem(allow('a'))).toBe(true);
    expect(isWideningItem(unblock('a'))).toBe(true);
    expect(isWideningItem(restrict('a'))).toBe(false);
    expect(isWideningItem(block('a'))).toBe(false);
  });

  it('refuses at build an alias in an allow or an unblock, naming the fix (aliases stay whole policies)', () => {
    const build = (item: OpItem) => () => mk([item]);
    expect(build(allow('<@flow> run', { expanded: 'node f.js run' }))).toThrow(/items\[0\].*alias.*whole polic/);
    expect(build(unblock('<@flow> run', { expanded: 'node f.js run' }))).toThrow(/alias.*whole polic/);
    // a restriction keeps its alias form (built behaviour)
    expect(build(restrict('<@flow> run', { expanded: 'node f.js run' }))).not.toThrow();
    expect(build(block('<@flow> run', { expanded: 'node f.js run' }))).not.toThrow();
  });

  it('names the index of the offending item', () => {
    expect(() => mk([allow('ok'), allow('<@a> b', { expanded: 'c b' })])).toThrow(/items\[1\]/);
  });

  it('adds no byte for (at, wid): the body has no such field, they are issuedAt and id', () => {
    const b = mk([allow('uptime', { limits: { maxCalls: 3 } })]);
    const text = canonicalize(b as never);
    expect(text).not.toMatch(/"at"|"wid"/);
    expect(Object.keys(b).sort()).toEqual(['adminKeyId', 'id', 'issuedAt', 'items', 'level', 'notAfter', 'notBefore', 'signer', 'target', 'v']);
  });
});

describe('policy-op format 2: strict body', () => {
  it('accepts an allow with limits and input, on defaults and a peer list, an unblock, and restrictions beside them', () => {
    const input = { format: 'text', maxBytes: 100, chars: ['letters', 'digits'] };
    expect(
      ok([
        allow('uptime'),
        allow('df -h', { limits: { maxCalls: 3, expiresAt: NOW + 3600 } }),
        allow('who', { list: `peers.${PEER}`, limits: { renewals: 2 } }),
        allow('cat', { input: input as never }),
        unblock('reboot'),
        restrict('ls', { scope: 'list' }),
        block('rm x'),
      ]),
    ).not.toThrow();
  });

  it('accepts a typed allow (template with a placeholder)', () => {
    expect(ok([allow('ping <host:name>')])).not.toThrow();
    expect(ok([allow('ping <host:hostname>')])).toThrow(/items\[0\].*unknown type/);
  });

  it('format 2 holds at least one allow or unblock (else it is a second spelling of format 1)', () => {
    expect(ok([restrict('a'), block('b')])).toThrow(/format 2.*allow or unblock.*format 1/);
  });

  it('refuses limits or input on a remove, a block or an unblock, and names why', () => {
    expect(ok([restrict('a', { limits: { maxCalls: 1 } })])).toThrow(/items\[0\].*limits.*remove/);
    expect(ok([unblock('a', { input: { format: 'text', maxBytes: 1, chars: ['letters'] } as never })])).toThrow(/items\[0\].*input.*remove/);
    expect(ok([allow('x'), block('a', { limits: { maxCalls: 1 } })])).toThrow(/items\[1\].*limits.*block/);
    expect(ok([allow('x'), block('a', { input: { format: 'text', maxBytes: 1, chars: ['letters'] } as never })])).toThrow(/items\[1\].*input.*block/);
  });

  it('validates limits and input like a policy entry (same rules, item index in the message)', () => {
    expect(ok([allow('a', { limits: { maxCalls: 0 } })])).toThrow(/items\[0\].*maxCalls/);
    expect(ok([allow('a', { limits: { expiresAt: 1.5 } })])).toThrow(/items\[0\].*expiresAt/);
    expect(ok([allow('a', { limits: { bogus: 1 } as never })])).toThrow(/items\[0\].*unknown limit "bogus"/);
    expect(ok([allow('a', { limits: undefined })])).toThrow(/items\[0\].*limits.*omitted/);
    expect(ok([allow('a'), allow('b', { input: { nope: 1 } as never })])).toThrow(/items\[1\]/);
  });

  it('refuses scope on an allow, and an alias marker in an allow text that reaches the assert', () => {
    expect(ok([allow('a', { scope: 'all' })])).toThrow(/scope/);
    expect(ok([allow('<@x> a', { expanded: 'b a' })])).toThrow(/alias.*whole polic/);
    expect(ok([unblock('<@x> a', { expanded: 'b a' })])).toThrow(/alias.*whole polic/);
  });

  it('keeps every other rule of format 1: unknown fields, list names, 32 items, 30 day window', () => {
    expect(ok([allow('a', { reason: 'x' } as never)])).toThrow(/unknown field "reason"/);
    expect(ok([allow('a', { list: 'allowed' })])).toThrow(/list/);
    expect(ok(Array.from({ length: 33 }, (_, i) => allow(`c${i}`)))).toThrow(/32/);
    expect(ok([allow('a')], { notAfter: NOW + OP_MAX_WINDOW_SECONDS })).not.toThrow();
    expect(ok([allow('a')], { notAfter: NOW + OP_MAX_WINDOW_SECONDS + 1 })).toThrow(/30 days/);
  });

  it('format 1 refuses what format 2 allows, with the built messages', () => {
    const v1 = (items: unknown[]) => () => assertPolicyOpBody({ ...mk([restrict('x')]), items }, WRITES);
    expect(v1([allow('a')])).toThrow(/allow is never an op/);
    expect(v1([unblock('a')])).toThrow(/unblock is never an op|unblock\) is never an op/);
    expect(v1([restrict('a', { limits: { maxCalls: 1 } })])).toThrow(/unknown field "limits"/);
  });

  it('refuses a format other than 1 and 2', () => {
    expect(ok([allow('a')], { v: 3 })).toThrow(/unsupported format 3.*formats 1 and 2/);
  });
});

describe('policy-op format 2: fail closed where it is not taken yet (old build, and every current caller)', () => {
  it('without the allowWrites option, a format 2 body is refused with the cause and the fix', () => {
    const b = mk([allow('uptime')]);
    expect(() => assertPolicyOpBody(b)).toThrow(/format 2.*allow.*(not taken|does not take)/);
    expect(() => signPolicyOp(b, admin.privateKeyPkcs8)).toThrow(/format 2/);
  });

  it('an old build reads only format 1: `v !== 1` is refused as an unsupported format with the update hint (built rule, unchanged line)', () => {
    // The current build with no option behaves like the old build for a format-2 body: the old line `r.v !== POLICY_OP_VERSION` is kept for it.
    expect(() => assertPolicyOpBody({ ...mk([restrict('x')]), v: 2 })).toThrow(/format 2/);
  });

  it('verifyPolicyOp refuses a signed format 2 op by default (malformed, fail closed) and accepts it with acceptWrites', () => {
    const signed = signPolicyOp(mk([allow('uptime', { limits: { maxCalls: 2 } })]), admin.privateKeyPkcs8, WRITES);
    const ctx = { adminPublicKey: admin.publicKey, targetUuid: TARGET };
    const refused = verifyPolicyOp(signed, ctx);
    expect(refused).toMatchObject({ ok: false, reason: 'malformed' });
    expect(refused.ok ? '' : refused.message).toMatch(/format 2/);
    expect(verifyPolicyOp(signed, { ...ctx, acceptWrites: true })).toMatchObject({ ok: true });
  });

  it('a tampered limit breaks the signature', () => {
    const signed = signPolicyOp(mk([allow('uptime', { limits: { maxCalls: 2 } })]), admin.privateKeyPkcs8, WRITES);
    const item = { ...signed.body.items[0], limits: { maxCalls: 200 } } as OpItem;
    const altered = { ...signed, body: { ...signed.body, items: [item] } };
    expect(verifyPolicyOp(altered, { adminPublicKey: admin.publicKey, targetUuid: TARGET, acceptWrites: true })).toMatchObject({ ok: false, reason: 'bad-signature' });
  });

  it('a format 1 op still verifies by default, unchanged', () => {
    const signed = signPolicyOp(mk([restrict('uptime')]), admin.privateKeyPkcs8);
    expect(verifyPolicyOp(signed, { adminPublicKey: admin.publicKey, targetUuid: TARGET })).toMatchObject({ ok: true });
  });
});

describe('policy-op format 2: admission bounds come from the convergent fold (not redefined)', () => {
  it('the window cap is the fold window cap', () => {
    expect(OP_MAX_WINDOW_SECONDS).toBe(WINDOW_MAX_SECONDS);
  });

  it('admitted at now, at +120 s ahead; refused clock-ahead at +121 s, expired after notAfter, with cause and fix', () => {
    const b = mk([allow('a')]);
    expect(checkPolicyOpAdmission(b, NOW)).toBeUndefined();
    expect(checkPolicyOpAdmission(b, NOW - SKEW_SECONDS)).toBeUndefined();
    expect(checkPolicyOpAdmission(b, NOW - SKEW_SECONDS - 1)).toMatchObject({ reason: 'clock-ahead', fix: expect.stringContaining('clock') });
    expect(checkPolicyOpAdmission(b, b.notAfter)).toBeUndefined();
    expect(checkPolicyOpAdmission(b, b.notAfter + 1)).toMatchObject({ reason: 'expired' });
  });

  it('a window above 30 days is refused by the same rule (a hand-made body, not built)', () => {
    const b = mk([allow('a')], { notAfter: NOW + WINDOW_MAX_SECONDS + 1 });
    expect(checkPolicyOpAdmission(b, NOW)).toMatchObject({ reason: 'window-too-long' });
  });

  it('a body whose notBefore is ahead of the clock by more than the skew is refused too (never deferred)', () => {
    const b = mk([allow('a')], { issuedAt: NOW, notBefore: NOW + 3 * SKEW_SECONDS, notAfter: NOW + 86_400 });
    expect(checkPolicyOpAdmission(b, NOW)).toMatchObject({ reason: 'clock-ahead' });
  });
});

describe('policy-op format 2: the writes of the fold', () => {
  const body = mk([allow('df -h', { limits: { maxCalls: 3, expiresAt: NOW + 3600 } }), unblock('reboot'), block('rm x'), restrict('ls', { list: `peers.${PEER}` })]);

  it('(at, wid) = (issuedAt, id) for every item; kinds follow the action; key = list, shell, expanded', () => {
    const w = policyOpWrites(body);
    expect(w).toHaveLength(4);
    for (const x of w) {
      expect(x.at).toBe(body.issuedAt);
      expect(x.wid).toBe(body.id);
    }
    expect(w.map((x) => x.kind)).toEqual(['put', 'remove', 'put', 'remove']);
    expect(new Set(w.map((x) => x.key)).size).toBe(4);
    expect(w[0]?.key).toBe('defaults\u0000sh\u0000df -h');
  });

  it('the payload of an allow carries its limits and entry expiry; a remove or a block carries none', () => {
    const w = policyOpWrites(body);
    expect(w[0]?.payload).toMatchObject({ expires: NOW + 3600, limits: { maxCalls: 3, expiresAt: NOW + 3600 } });
    expect(w[1]?.payload).toBeUndefined();
    expect(w[2]?.payload).toBeUndefined();
  });

  it('feeds the fold: the allow is admitted and allowed, a later unblock-style remove of the same key beats it', () => {
    const doc = (b: PolicyOpBody) => ({ id: b.id, issuedAt: b.issuedAt, notAfter: b.notAfter, writes: policyOpWrites(b) });
    const put = mk([allow('df -h')], { id: 'P'.repeat(22) });
    const rm = mk([restrict('df -h')], { id: 'R'.repeat(22), issuedAt: NOW + 10, notBefore: NOW + 10, notAfter: NOW + 10 + 3 * 86_400 });
    const a = admitDocument(emptyFoldState(), doc(put), NOW + 20);
    expect(a.result.outcome).toBe('admitted');
    const key = 'defaults\u0000sh\u0000df -h';
    expect(isAllowed(a.state, key, NOW + 20)).toBe(true);
    const b = admitDocument(a.state, doc(rm), NOW + 20);
    expect(isAllowed(b.state, key, NOW + 20)).toBe(false);
    expect(RETENTION_SECONDS).toBeGreaterThan(WINDOW_MAX_SECONDS);
  });
});

describe('policy-op format 2: fixed vector (the same file is read by the webcrypto twin)', () => {
  const vector = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'policyOpAllowVector.json'), 'utf8')) as {
    seedHex: string;
    publicKey: string;
    adminKeyId: string;
    input: { target: string; signer: string; now: number; id: string; windowSeconds: number; items: OpItem[] };
    body: PolicyOpBody;
    canonicalBody: string;
    signature: string;
  };
  const pkcs8 = new Uint8Array(Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(vector.seedHex, 'hex')]));

  it('the key of the vector is the one its public key and id say', () => {
    expect(keyId(vector.publicKey)).toBe(vector.adminKeyId);
  });

  it('builds the body of the vector, with these canonical bytes (format 2, level 1, no at/wid)', () => {
    const body = buildPolicyOp({ ...vector.input, adminKeyId: vector.adminKeyId });
    expect(body).toEqual(vector.body);
    expect(canonicalize(body as never)).toBe(vector.canonicalBody);
    expect(vector.body.v).toBe(2);
  });

  it('signs these bytes (Ed25519 is deterministic) and a target verifies them', () => {
    const signed = signPolicyOp(vector.body, pkcs8, WRITES);
    expect(signed.signature).toBe(vector.signature);
    expect(verifyPolicyOp(signed, { adminPublicKey: vector.publicKey, targetUuid: vector.input.target, acceptWrites: true })).toMatchObject({ ok: true });
  });
});
