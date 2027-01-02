import { describe, expect, it } from 'vitest';
import { generateSigningKeyPair, keyId } from './keys.js';
import { signPolicy, type PolicyBody, type SignedPolicy } from './policy.js';
import { POLICY_READ_DOMAIN, POLICY_READ_MAX_DOCUMENT_BYTES, buildPolicyReadAnswer, newPolicyRead, parsePolicyReadAnswer, signPolicyRead, verifyFetchedBase, verifyPolicyRead } from './policyRead.js';
import { signDocument } from './signed.js';
import { parseJsonObject } from './isRecord.js';

const ADMIN_MACHINE = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const TARGET = '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
const NOW = 1_800_000_000;

function setup() {
  const admin = generateSigningKeyPair();
  const body = newPolicyRead({ source: ADMIN_MACHINE, target: TARGET, now: NOW });
  return { admin, body, signed: signPolicyRead(body, admin.privateKeyPkcs8) };
}
const ctx = (adminPublicKey: string, over: Partial<{ now: number; selfUuid: string; peerUuid: string }> = {}) => ({ adminPublicKey, selfUuid: TARGET, peerUuid: ADMIN_MACHINE, now: NOW + 1, ...over });

describe('policy-read request (signed by the admin key)', () => {
  it('has a fresh id and nonce and a short lifetime', () => {
    const a = newPolicyRead({ source: ADMIN_MACHINE, target: TARGET, now: NOW });
    const b = newPolicyRead({ source: ADMIN_MACHINE, target: TARGET, now: NOW });
    expect(a.id).not.toBe(b.id);
    expect(a.nonce).not.toBe(b.nonce);
    expect(a.expiresAt - a.issuedAt).toBeLessThanOrEqual(60);
  });

  it('is accepted when signed by the admin key, for this target, from the machine that sent it', () => {
    const { admin, signed } = setup();
    expect(verifyPolicyRead(signed, ctx(admin.publicKey))).toMatchObject({ ok: true, body: { target: TARGET } });
  });

  it('is refused when signed by another key (a peer without the admin key)', () => {
    const { signed } = setup();
    expect(verifyPolicyRead(signed, ctx(generateSigningKeyPair().publicKey))).toMatchObject({ ok: false, reason: 'bad-signature' });
  });

  it('is refused when it was signed for another domain (a requests-list signature cannot be replayed here)', () => {
    const { admin, body } = setup();
    const other = { body, signature: signDocument('machine/requests-list/v1', body as never, admin.privateKeyPkcs8) };
    expect(verifyPolicyRead(other, ctx(admin.publicKey))).toMatchObject({ ok: false, reason: 'bad-signature' });
    expect(POLICY_READ_DOMAIN).toBe('machine/policy-read/v1');
  });

  it('is refused when addressed to another machine', () => {
    const { admin, signed } = setup();
    expect(verifyPolicyRead(signed, ctx(admin.publicKey, { selfUuid: '2c5d1e2f-3a4b-4c6d-8e7f-abcdef012345' }))).toMatchObject({ ok: false, reason: 'wrong-target' });
  });

  it('is refused on a connection of another machine than the one named in the request', () => {
    const { admin, signed } = setup();
    expect(verifyPolicyRead(signed, ctx(admin.publicKey, { peerUuid: '3c5d1e2f-3a4b-4c6d-8e7f-abcdef012345' }))).toMatchObject({ ok: false, reason: 'source-mismatch' });
  });

  it('is refused when expired or dated in the future, with the clock hint', () => {
    const { admin, signed } = setup();
    expect(verifyPolicyRead(signed, ctx(admin.publicKey, { now: NOW + 500 }))).toMatchObject({ ok: false, reason: 'expired', message: expect.stringContaining('clocks') });
    expect(verifyPolicyRead(signed, ctx(admin.publicKey, { now: NOW - 500 }))).toMatchObject({ ok: false, reason: 'not-yet-valid' });
  });

  it('is refused when it lives longer than 60 seconds', () => {
    const { admin, body } = setup();
    const long = { ...body, expiresAt: body.issuedAt + 600 };
    expect(verifyPolicyRead({ body: long, signature: signDocument(POLICY_READ_DOMAIN, long as never, admin.privateKeyPkcs8) }, ctx(admin.publicKey))).toMatchObject({ ok: false, reason: 'lifetime-too-long' });
  });

  it('is refused with an extra field, a missing one, or garbage', () => {
    const { admin, body } = setup();
    const extra = { ...body, limit: 10 };
    expect(verifyPolicyRead({ body: extra, signature: signDocument(POLICY_READ_DOMAIN, extra as never, admin.privateKeyPkcs8) }, ctx(admin.publicKey))).toMatchObject({ ok: false, reason: 'malformed' });
    const { nonce: _nonce, ...missing } = body;
    expect(verifyPolicyRead({ body: missing, signature: signDocument(POLICY_READ_DOMAIN, missing as never, admin.privateKeyPkcs8) }, ctx(admin.publicKey))).toMatchObject({ ok: false, reason: 'malformed' });
    expect(verifyPolicyRead('garbage', ctx(admin.publicKey))).toMatchObject({ ok: false, reason: 'malformed' });
    expect(verifyPolicyRead(undefined, ctx(admin.publicKey))).toMatchObject({ ok: false, reason: 'malformed' });
  });
});

function signedPolicy(adminPriv: Uint8Array, adminPub: string, over: Partial<PolicyBody> = {}): SignedPolicy {
  const body: PolicyBody = { v: 1, target: TARGET, version: 55, baseVersion: 54, adminKeyId: keyId(adminPub), issuedAt: NOW - 100, notBefore: NOW - 100, notAfter: NOW - 50, defaults: [{ shell: 'sh', command: 'echo hi' }], peers: {}, ...over };
  return signPolicy(body, adminPriv);
}

describe('policy-read answer', () => {
  const admin = generateSigningKeyPair();
  const doc = signedPolicy(admin.privateKeyPkcs8, admin.publicKey);
  const data = { id: '7c5d1e2f-3a4b-4c6d-8e7f-abcdef012345', now: NOW, mode: 'admin' as const, version: 55, highestSeen: 55, document: doc };

  it('is built as { type, id, now, mode, version, highestSeen, document }', () => {
    const answer = buildPolicyReadAnswer(data, 1_000_000);
    expect(answer).toEqual({ type: 'policy-read', ...data });
  });

  it('carries no document when the machine has no policy or is in mode local', () => {
    const { document: _d, ...none } = data;
    expect(buildPolicyReadAnswer({ ...none, version: 0, highestSeen: 0 }, 1_000_000)).not.toHaveProperty('document');
    expect(buildPolicyReadAnswer({ ...none, mode: 'local' }, 1_000_000)).not.toHaveProperty('document');
  });

  it('throws, naming the size and the fix, when the document does not fit the frame', () => {
    expect(() => buildPolicyReadAnswer(data, 100)).toThrow(/does not fit/);
  });

  it('is parsed strictly: the same answer comes back', () => {
    const parsed = parsePolicyReadAnswer(JSON.parse(JSON.stringify(buildPolicyReadAnswer(data, 1_000_000))), data.id);
    expect(parsed).toMatchObject({ ok: true, answer: { mode: 'admin', version: 55, highestSeen: 55 } });
  });

  // MACH-382: sent only to a reader that asked, because an older reader refuses any unknown field.
  it('carries keptByWrites only to a reader that asked for it, as ascending places in the defaults of the document', () => {
    const answer = JSON.parse(JSON.stringify(buildPolicyReadAnswer({ ...data, keptByWrites: [0] }, 1_000_000))) as Record<string, unknown>;
    expect(parsePolicyReadAnswer(answer, data.id, { kept: true })).toMatchObject({ ok: true, answer: { keptByWrites: [0] } });
    expect(parsePolicyReadAnswer(answer, data.id)).toMatchObject({ ok: false, message: expect.stringContaining('unknown field "keptByWrites"') });
    // An older target says nothing: still valid.
    const silent = parsePolicyReadAnswer(JSON.parse(JSON.stringify(buildPolicyReadAnswer(data, 1_000_000))), data.id, { kept: true });
    expect(silent.ok && silent.answer.keptByWrites).toBeUndefined();
    for (const keptByWrites of ['0', [doc.body.defaults.length], [-1], [0, 0], [0.5]]) {
      expect(parsePolicyReadAnswer({ ...answer, keptByWrites }, data.id, { kept: true })).toMatchObject({ ok: false, message: expect.stringContaining('keptByWrites') });
    }
  });

  it('is malformed when it answers another request id', () => {
    expect(parsePolicyReadAnswer(buildPolicyReadAnswer(data, 1_000_000), '8c5d1e2f-3a4b-4c6d-8e7f-abcdef012345')).toMatchObject({ ok: false, message: expect.stringContaining('another request') });
  });

  it('is malformed with an unknown field, a wrong type, a bad mode or a negative counter', () => {
    const good = parseJsonObject(JSON.stringify(buildPolicyReadAnswer(data, 1_000_000)), 'the parsed JSON');
    for (const bad of [{ ...good, extra: 1 }, { ...good, version: '55' }, { ...good, mode: 'owner' }, { ...good, highestSeen: -1 }, { ...good, now: 1.5 }, { ...good, document: 'x' }, { ...good, document: { body: {}, signature: 1 } }, { ...good, document: { ...doc, extra: 1 } }]) {
      expect(parsePolicyReadAnswer(bad, data.id)).toMatchObject({ ok: false, message: expect.stringContaining('incompatible version') });
    }
    expect(parsePolicyReadAnswer(null, data.id)).toMatchObject({ ok: false });
  });

  it('is malformed when the document is over the cap', () => {
    const big = { ...doc, signature: 'x'.repeat(POLICY_READ_MAX_DOCUMENT_BYTES + 1) };
    expect(parsePolicyReadAnswer({ ...JSON.parse(JSON.stringify(buildPolicyReadAnswer(data, 1_000_000))), document: big }, data.id)).toMatchObject({ ok: false, message: expect.stringContaining('too large') });
  });
});

describe('verifyFetchedBase (the checks of the admin before it builds on what a target says)', () => {
  const admin = generateSigningKeyPair();
  const base = (over: Partial<{ now: number; cache: { version: number; readAt?: number } }> = {}) => ({ adminPublicKey: admin.publicKey, targetUuid: TARGET, targetName: 'mac-m2', now: NOW, ...over });
  const rawAnswer = (over: Record<string, unknown> = {}) => ({ type: 'policy-read' as const, id: 'i', now: NOW, mode: 'admin' as const, version: 55, highestSeen: 55, document: signedPolicy(admin.privateKeyPkcs8, admin.publicKey), ...over });
  const answer = (over: Record<string, unknown> = {}) => rawAnswer(over) as never;

  it('accepts a verified document and returns it as the base with its version', () => {
    expect(verifyFetchedBase(answer(), base())).toMatchObject({ ok: true, version: 55, base: { body: { version: 55 } }, warnings: [] });
  });

  it('accepts an expired notAfter: it bounds when a document may be APPLIED, not how long it stays in force', () => {
    expect(verifyFetchedBase(answer(), base({ now: NOW + 10_000_000 }))).toMatchObject({ ok: true });
  });

  it('refuses mode local with the fix of the existing mode-local refusal', () => {
    const { document: _d, ...rest } = rawAnswer();
    const r = verifyFetchedBase({ ...rest, mode: 'local' } as never, base());
    expect(r).toMatchObject({ ok: false, reason: 'mode-local' });
    expect(r.ok === false && r.fix).toContain('machine policy delegate');
  });

  it('version 0 without a document is "no policy yet": base is nothing', () => {
    const { document: _d, ...rest } = rawAnswer();
    expect(verifyFetchedBase({ ...rest, version: 0, highestSeen: 0 } as never, base())).toMatchObject({ ok: true, version: 0, base: undefined });
  });

  it('version above 0 without a document is inconsistent', () => {
    const { document: _d, ...rest } = rawAnswer();
    expect(verifyFetchedBase(rest as never, base())).toMatchObject({ ok: false, reason: 'inconsistent' });
  });

  it('a document for another machine names both uuids', () => {
    const other = '5e5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
    const r = verifyFetchedBase(answer({ document: signedPolicy(admin.privateKeyPkcs8, admin.publicKey, { target: other }) }), base());
    expect(r).toMatchObject({ ok: false, reason: 'wrong-target' });
    expect(r.ok === false && r.cause).toContain(other);
    expect(r.ok === false && r.cause).toContain(TARGET);
  });

  it('a document whose version differs from the announced one is inconsistent, naming both', () => {
    const r = verifyFetchedBase(answer({ version: 56, highestSeen: 56 }), base());
    expect(r).toMatchObject({ ok: false, reason: 'inconsistent' });
    expect(r.ok === false && r.cause).toMatch(/56.*55|55.*56/);
  });

  it('another admin key names both key ids and the command that compares them', () => {
    const rogue = generateSigningKeyPair();
    const r = verifyFetchedBase(answer({ document: signedPolicy(rogue.privateKeyPkcs8, rogue.publicKey) }), base());
    expect(r).toMatchObject({ ok: false, reason: 'wrong-admin-key' });
    expect(r.ok === false && r.cause).toContain(keyId(rogue.publicKey));
    expect(r.ok === false && r.cause).toContain(keyId(admin.publicKey));
    expect(r.ok === false && r.fix).toContain('machine admin key status');
  });

  it('a body altered after signing is refused as a bad signature', () => {
    const doc = signedPolicy(admin.privateKeyPkcs8, admin.publicKey);
    const altered = { ...doc, body: { ...doc.body, defaults: [{ shell: 'sh', command: 'rm -rf /' }] } };
    expect(verifyFetchedBase(answer({ document: altered }), base())).toMatchObject({ ok: false, reason: 'bad-signature' });
  });

  it('a body version above what this build reads says to update THIS machine', () => {
    const doc = signedPolicy(admin.privateKeyPkcs8, admin.publicKey);
    // Signed by the real admin key but of a newer body version: the signature holds, the reader cannot parse it.
    const body = { ...doc.body, v: 8 };
    const future = { body, signature: signDocument('machine/policy/v1', body as never, admin.privateKeyPkcs8) };
    const r = verifyFetchedBase(answer({ document: future }), base());
    expect(r).toMatchObject({ ok: false, reason: 'unsupported-body-version' });
    expect(r.ok === false && r.fix).toContain('machine cli update');
    expect(r.ok === false && r.fix).toContain('THIS machine');
  });

  it('a signed body that is not a valid policy is refused as invalid', () => {
    const doc = signedPolicy(admin.privateKeyPkcs8, admin.publicKey);
    const body = { ...doc.body, baseVersion: 3 };
    const broken = { body, signature: signDocument('machine/policy/v1', body as never, admin.privateKeyPkcs8) };
    expect(verifyFetchedBase(answer({ document: broken }), base())).toMatchObject({ ok: false, reason: 'invalid-document' });
  });

  it('highestSeen above version refuses before signing: the target was restored', () => {
    const r = verifyFetchedBase(answer({ highestSeen: 60 }), base());
    expect(r).toMatchObject({ ok: false, reason: 'restored-target' });
    expect(r.ok === false && r.cause).toContain('55');
    expect(r.ok === false && r.cause).toContain('60');
    expect(r.ok === false && r.fix).toContain('getting-started.md');
  });

  it('highestSeen above version also refuses version 0 (a wiped target)', () => {
    const { document: _d, ...rest } = rawAnswer();
    expect(verifyFetchedBase({ ...rest, version: 0, highestSeen: 4 } as never, base())).toMatchObject({ ok: false, reason: 'restored-target' });
  });

  it('older than the cache warns with both versions and builds on the fetched base', () => {
    const r = verifyFetchedBase(answer({ version: 50, highestSeen: 50, document: signedPolicy(admin.privateKeyPkcs8, admin.publicKey, { version: 50, baseVersion: 49 }) }), base({ cache: { version: 55, readAt: NOW - 3600 } }));
    expect(r).toMatchObject({ ok: true, version: 50 });
    expect(r.ok && r.warnings).toHaveLength(1);
    expect(r.ok && r.warnings[0]).toMatch(/50/);
    expect(r.ok && r.warnings[0]).toMatch(/55/);
  });

  it('equal or higher than the cache raises no warning', () => {
    expect(verifyFetchedBase(answer(), base({ cache: { version: 55 } }))).toMatchObject({ ok: true, warnings: [] });
    expect(verifyFetchedBase(answer(), base({ cache: { version: 4 } }))).toMatchObject({ ok: true, warnings: [] });
  });
});
