import { describe, expect, it } from 'vitest';
import type { Json } from './canonical.js';
import { buildDocument, documentId, MAX_DOCUMENT_BYTES, verifyDocument } from './document.js';
import { generateSigningKeyPair, keyId } from './keys.js';
import { signPolicy, type PolicyBody, type PolicyEntry } from './policy.js';

// The relay accepts a document up to 64 KiB (poc-node 7e23cc2, 2026-12-06; it was 16 KiB): the builder and the verifier follow it.

const NOW = 1_800_000_000;
const TO = '11111111-1111-4111-8111-111111111111';
const PEER = '22222222-2222-4222-8222-222222222222';

function policyOf(listSizes: number[], commandLength: number) {
  const admin = generateSigningKeyPair();
  const recipient = generateSigningKeyPair();
  const list = (n: number, tag: string): PolicyEntry[] => Array.from({ length: n }, (_, i) => ({ shell: 'sh', command: `${tag}${i} `.padEnd(commandLength, 'x') }));
  const body: PolicyBody = {
    v: 1,
    target: TO,
    version: 2,
    baseVersion: 1,
    adminKeyId: keyId(admin.publicKey),
    issuedAt: NOW - 10,
    notBefore: NOW - 10,
    notAfter: NOW + 1000,
    defaults: list(listSizes[0] as number, 'd'),
    peers: listSizes[1] === undefined ? {} : { [PEER]: list(listSizes[1], 'p') },
  };
  const signed = signPolicy(body, admin.privateKeyPkcs8);
  const input = { kind: 'policy' as const, to: TO, id: documentId('policy:cap'), issuedAt: NOW - 10, expiresAt: NOW + 1000, payload: signed as unknown as Json, recipientIdentityPublicKey: recipient.publicKey };
  return { admin, recipient, input };
}

describe('the document cap is 64 KiB', () => {
  it('is 64 KiB', () => {
    expect(MAX_DOCUMENT_BYTES).toBe(64 * 1024);
  });

  it('a policy of about 20 KB (over the old 16 KiB cap) is built, and its addressee verifies and opens it', () => {
    const { admin, recipient, input } = policyOf([150], 110);
    const built = buildDocument(input as never, admin.privateKeyPkcs8);
    const size = Buffer.byteLength(JSON.stringify(built));
    expect(size).toBeGreaterThan(16 * 1024);
    expect(size).toBeLessThan(MAX_DOCUMENT_BYTES);
    const verified = verifyDocument(built, { adminPublicKey: admin.publicKey, selfUuid: TO, now: NOW, identityPrivateKeyPkcs8: recipient.privateKeyPkcs8 });
    expect(verified.ok, verified.ok ? '' : verified.message).toBe(true);
    expect(verified.ok && verified.kind === 'policy' && verified.policy.body.defaults).toHaveLength(150);
  });

  it('a policy over 64 KiB sealed is refused loudly: the number of entries, the sizes and the fix', () => {
    const { admin, input } = policyOf([200, 200], 400);
    expect(() => buildDocument(input as never, admin.privateKeyPkcs8)).toThrow(/^the policy has 400 entries \(\d+ bytes sealed, limit 65536\): remove entries you no longer need on the Allowed page/);
  });

  it('the addressee refuses a document over the cap before the signature, and says the cause and the fix', () => {
    const { admin, recipient, input } = policyOf([1], 100);
    const built = buildDocument(input as never, admin.privateKeyPkcs8);
    const huge = { ...built, body: { ...built.body, payload: { sealed: 'A'.repeat(MAX_DOCUMENT_BYTES) } } };
    const verified = verifyDocument(huge as never, { adminPublicKey: admin.publicKey, selfUuid: TO, now: NOW, identityPrivateKeyPkcs8: recipient.privateKeyPkcs8 });
    expect(verified).toMatchObject({ ok: false, reason: 'too-large' });
    expect(verified.ok ? '' : verified.message).toMatch(/limit is 65536 bytes \(64 KiB\).*machine cli update/);
  });
});
