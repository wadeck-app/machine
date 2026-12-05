import { describe, expect, it } from 'vitest';
import { ADDRESS_RECORD_DOMAIN, MAX_ADDRESS_RECORD_BYTES, assertAddressRecordBody, buildAddressRecord, verifyAddressRecord, type SignedAddressRecord } from './addressRecord.js';
import { generateSigningKeyPair } from './keys.js';
import { signDocument } from './signed.js';
import type { Json } from './canonical.js';

// Release R1 of policy-mode-exposure.md (decision 132): readers accept v1 and v2, writers still write v1.
const UUID = '6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const NOW = 1_800_000_000;
const key = generateSigningKeyPair();
const registered = { uuid: UUID, identityPublicKey: key.publicKey };
const ADDR = [{ host: '192.168.1.20', port: 47921 }];

function v2(overrides: Record<string, unknown> = {}): SignedAddressRecord {
  const body = { v: 2, uuid: UUID, addresses: ADDR, seq: 5, issuedAt: NOW, policyMode: 'local', ...overrides };
  return { body: body as never, signature: signDocument(ADDRESS_RECORD_DOMAIN, body as Json, key.privateKeyPkcs8) };
}

describe('address record v2 (R1: readers)', () => {
  it('a v1 record still verifies and carries no policyMode', () => {
    const r = verifyAddressRecord(buildAddressRecord({ uuid: UUID, addresses: ADDR, seq: 1, issuedAt: NOW }, key.privateKeyPkcs8), registered, NOW);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.body.v).toBe(1);
      expect(r.policyMode).toBeUndefined();
    }
  });

  it('writers still write v1 in R1', () => {
    const rec = buildAddressRecord({ uuid: UUID, addresses: ADDR, seq: 1, issuedAt: NOW }, key.privateKeyPkcs8);
    expect(rec.body.v).toBe(1);
    expect('policyMode' in rec.body).toBe(false);
  });

  it.each(['admin', 'local'] as const)('a v2 record with policyMode %s verifies and returns it', (mode) => {
    expect(verifyAddressRecord(v2({ policyMode: mode }), registered, NOW)).toMatchObject({ ok: true, policyMode: mode });
  });

  it.each([['root'], [''], [null], [1], [true], [['admin']]])('a v2 policyMode %j is malformed', (value) => {
    expect(verifyAddressRecord(v2({ policyMode: value }), registered, NOW)).toMatchObject({ ok: false, reason: 'malformed', message: expect.stringMatching(/policyMode.*admin.*local/) });
  });

  it('a v2 record without policyMode is malformed', () => {
    const body: Record<string, unknown> = { v: 2, uuid: UUID, addresses: ADDR, seq: 5, issuedAt: NOW };
    const rec = { body, signature: signDocument(ADDRESS_RECORD_DOMAIN, body as Json, key.privateKeyPkcs8) } as unknown as SignedAddressRecord;
    expect(verifyAddressRecord(rec, registered, NOW)).toMatchObject({ ok: false, reason: 'malformed', message: expect.stringMatching(/missing field "policyMode"/) });
  });

  it('a v1 record with policyMode is malformed (unknown field)', () => {
    expect(verifyAddressRecord(v2({ v: 1 }), registered, NOW)).toMatchObject({ ok: false, reason: 'malformed', message: expect.stringMatching(/unknown field "policyMode"/) });
  });

  it('v 3 names the fix and the versions this build reads', () => {
    expect(() => assertAddressRecordBody({ v: 3, uuid: UUID, addresses: [], seq: 1, issuedAt: 1, policyMode: 'admin' })).toThrow(/unsupported version 3 \(this build reads versions 1 and 2\).*machine cli update/);
  });

  it('seq is shared: a v1 replayed after a v2 is a rollback, the same seq with other bytes is same-seq', () => {
    const first = v2({ seq: 7 });
    const seen = { seq: 7, signature: first.signature };
    const older = buildAddressRecord({ uuid: UUID, addresses: ADDR, seq: 6, issuedAt: NOW }, key.privateKeyPkcs8);
    expect(verifyAddressRecord(older, registered, NOW, seen)).toMatchObject({ ok: false, reason: 'rollback' });
    const same = buildAddressRecord({ uuid: UUID, addresses: ADDR, seq: 7, issuedAt: NOW }, key.privateKeyPkcs8);
    expect(verifyAddressRecord(same, registered, NOW, seen)).toMatchObject({ ok: false, reason: 'same-seq' });
    expect(verifyAddressRecord(v2({ seq: 7, policyMode: 'admin' }), registered, NOW, seen)).toMatchObject({ ok: false, reason: 'same-seq' });
  });

  it('the signature of a v2 body does not verify once the key is dropped or the value changed', () => {
    const rec = v2();
    const { policyMode: _dropped, ...rest } = rec.body as unknown as Record<string, unknown>;
    expect(verifyAddressRecord({ body: { ...rest, v: 1 }, signature: rec.signature }, registered, NOW)).toMatchObject({ ok: false, reason: 'bad-signature' });
    expect(verifyAddressRecord({ body: { ...rec.body, policyMode: 'admin' }, signature: rec.signature }, registered, NOW)).toMatchObject({ ok: false, reason: 'bad-signature' });
  });

  it('a v2 record of 8 long IPv6 addresses is readable within the 2 KiB limit', () => {
    const addresses = Array.from({ length: 8 }, (_, i) => ({ host: `2001:0db8:85a3:0000:0000:8a2e:0370:73${i}4`, port: 47921 }));
    expect(verifyAddressRecord(v2({ addresses }), registered, NOW).ok).toBe(true);
    expect(JSON.stringify(v2({ addresses })).length).toBeLessThanOrEqual(MAX_ADDRESS_RECORD_BYTES);
  });
});
