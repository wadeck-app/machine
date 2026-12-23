import { POLICY_READ_DOMAIN as CORE_DOMAIN, signPolicyRead as coreSign, verifyPolicyRead } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { newPair, uuid, webKeyFrom } from '../test-support/kit.js';
import { markLocked } from './signed.js';
import { POLICY_READ_DOMAIN, newPolicyReadBody, signPolicyRead } from './policyRead.js';

// The read-only `policy-read` request of the page (MACH-174 D1): the admin machine asks a target for the policy it enforces NOW, before a change is built on it. Signed in the
// browser with the admin key; the module backend and the daemon only forward it. The peer is machine-core: what is built and signed here must be accepted by its verifier.

const SOURCE = uuid();
const TARGET = uuid();
const NOW = Math.floor(Date.now() / 1000);

describe('policy-read document of the browser', () => {
  it('uses the domain of machine-core', () => {
    expect(POLICY_READ_DOMAIN).toBe(CORE_DOMAIN);
  });

  it('is accepted by the verifier of the target when signed with the admin key', async () => {
    const admin = newPair();
    const signed = await signPolicyRead(newPolicyReadBody({ source: SOURCE, target: TARGET, now: NOW }), await webKeyFrom(admin));
    expect(verifyPolicyRead(signed, { adminPublicKey: admin.publicKey, selfUuid: TARGET, peerUuid: SOURCE, now: NOW + 1 })).toMatchObject({ ok: true, body: { source: SOURCE, target: TARGET } });
  });

  it('gives the same signature as machine-core for the same body (Ed25519 is deterministic)', async () => {
    const admin = newPair();
    const body = newPolicyReadBody({ source: SOURCE, target: TARGET, now: NOW });
    expect((await signPolicyRead(body, await webKeyFrom(admin))).signature).toBe(coreSign(body, admin.privateKeyPkcs8).signature);
  });

  it('is refused by the verifier when signed by another key, or addressed to another machine', async () => {
    const admin = newPair();
    const other = await signPolicyRead(newPolicyReadBody({ source: SOURCE, target: TARGET, now: NOW }), await webKeyFrom(newPair()));
    expect(verifyPolicyRead(other, { adminPublicKey: admin.publicKey, selfUuid: TARGET, peerUuid: SOURCE, now: NOW })).toMatchObject({ ok: false, reason: 'bad-signature' });
    const mine = await signPolicyRead(newPolicyReadBody({ source: SOURCE, target: TARGET, now: NOW }), await webKeyFrom(admin));
    expect(verifyPolicyRead(mine, { adminPublicKey: admin.publicKey, selfUuid: uuid(), peerUuid: SOURCE, now: NOW })).toMatchObject({ ok: false, reason: 'wrong-target' });
  });

  it('has a fresh id and nonce each time, lives 30 seconds and has no `limit` field (the body of requests-list without it)', () => {
    const a = newPolicyReadBody({ source: SOURCE, target: TARGET, now: NOW });
    const b = newPolicyReadBody({ source: SOURCE, target: TARGET, now: NOW });
    expect(a.id).not.toBe(b.id);
    expect(a.nonce).not.toBe(b.nonce);
    expect(a.expiresAt - a.issuedAt).toBe(30);
    expect(Object.keys(a).sort()).toEqual(['expiresAt', 'id', 'issuedAt', 'nonce', 'source', 'target', 'v']);
  });

  it('refuses to build a body the peer would refuse: a source or target that is not a uuid', () => {
    expect(() => newPolicyReadBody({ source: 'nope', target: TARGET, now: NOW })).toThrow(/source/);
    expect(() => newPolicyReadBody({ source: SOURCE, target: 'nope', now: NOW })).toThrow(/target/);
  });

  it('refuses a locked key', async () => {
    const key = await webKeyFrom(newPair());
    markLocked(key);
    await expect(signPolicyRead(newPolicyReadBody({ source: SOURCE, target: TARGET, now: NOW }), key)).rejects.toThrow(/locked/);
  });
});

describe('the signer validator of policy-read (extension)', () => {
  it('accepts exactly the bodies machine-core builds, and the bodies built here', async () => {
    const { assertBodyForDomain } = await import('./signer/bodies.js');
    const { newPolicyRead } = await import('@wadeck-app/machine-core');
    expect(() => assertBodyForDomain(POLICY_READ_DOMAIN, newPolicyRead({ source: SOURCE, target: TARGET, now: NOW }))).not.toThrow();
    expect(() => assertBodyForDomain(POLICY_READ_DOMAIN, newPolicyReadBody({ source: SOURCE, target: TARGET, now: NOW }))).not.toThrow();
  });
});
