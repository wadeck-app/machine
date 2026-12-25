import { describe, expect, it } from 'vitest';
import type { Json } from './canonical.js';
import { TOPIC_PATTERN as APP_TOPIC_PATTERN } from './appMessage.js';
import { DOCUMENT_KINDS, buildDocument, documentId, verifyDocument, verifyDocumentEnvelope } from './document.js';
import { generateSigningKeyPair, keyId } from './keys.js';
import { TOPIC_PATTERN, signMessageRights, type MessageRightsBody } from './messageRights.js';
import { signDocument } from './signed.js';

// distributed-mode.md step 6: a `message-rights` document carries the admin-signed manifest, sealed to the addressee like every other document.

const NOW = 1_800_000_000;
const SELF = '14695579-c70a-44ea-9831-5284c05ea5a2';
const YOGA = '6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f';

function setup() {
  const admin = generateSigningKeyPair();
  const machine = generateSigningKeyPair();
  const body: MessageRightsBody = { v: 1, adminKeyId: keyId(admin.publicKey), serial: NOW, issuedAt: NOW, rights: [{ receiver: SELF, origin: YOGA, topics: ['task'] }] };
  const document = (payload: unknown, to = SELF) =>
    buildDocument({ kind: 'message-rights', to, id: documentId('message-rights:test'), issuedAt: NOW - 10, expiresAt: NOW + 1000, payload: payload as Json, recipientIdentityPublicKey: machine.publicKey }, admin.privateKeyPkcs8);
  const ctx = (over: Record<string, unknown> = {}) => ({ adminPublicKey: admin.publicKey, selfUuid: SELF, now: NOW, identityPrivateKeyPkcs8: machine.privateKeyPkcs8, ...over });
  return { admin, machine, body, document, ctx };
}

describe('message-rights documents', () => {
  it('is a document kind', () => {
    expect(DOCUMENT_KINDS).toContain('message-rights');
  });

  it('the topic pattern of the manifest is the one of the messages (no drift)', () => {
    expect(TOPIC_PATTERN.source).toBe(APP_TOPIC_PATTERN.source);
  });

  it('the addressee opens one and gets the signed manifest', () => {
    const { admin, body, document, ctx } = setup();
    const signed = signMessageRights(body, admin.privateKeyPkcs8);
    expect(verifyDocument(document(signed), ctx())).toMatchObject({ ok: true, kind: 'message-rights', messageRights: signed });
  });

  it('travels sealed: the relay reads the type tag, never a topic or a machine', () => {
    const { admin, body, document } = setup();
    const doc = document(signMessageRights(body, admin.privateKeyPkcs8));
    expect(doc.body.kind).toBe('message-rights');
    expect(JSON.stringify(doc)).not.toContain(YOGA);
    expect(JSON.stringify(doc)).not.toContain('"task"');
  });

  it('refuses a manifest signed by another key (a forged widening), naming the cause', () => {
    const { body, document, ctx } = setup();
    const stranger = generateSigningKeyPair();
    const verified = verifyDocument(document(signMessageRights({ ...body, adminKeyId: keyId(stranger.publicKey) }, stranger.privateKeyPkcs8)), ctx());
    expect(verified).toMatchObject({ ok: false, reason: 'invalid-payload' });
    expect((verified as { message: string }).message).toMatch(/message-rights manifest that is not valid \(wrong-admin-key\)/);
  });

  it('refuses a manifest whose body was widened after signing (bad signature)', () => {
    const { admin, body, document, ctx } = setup();
    const signed = signMessageRights(body, admin.privateKeyPkcs8);
    const widened = { body: { ...signed.body, rights: [{ receiver: SELF, origin: YOGA, topics: ['other', 'task'] }] }, signature: signed.signature };
    const verified = verifyDocument(document(widened), ctx());
    expect(verified).toMatchObject({ ok: false, reason: 'invalid-payload' });
    expect((verified as { message: string }).message).toMatch(/\(bad-signature\)/);
  });

  it('refuses a payload with another shape before sealing it', () => {
    const { admin, body, document } = setup();
    const signed = signMessageRights(body, admin.privateKeyPkcs8);
    expect(() => document({ ...signed, extra: 1 })).toThrow(/unknown field "extra"/);
    expect(() => document({ body: { ...body, k: 0 }, signature: 'x' })).toThrow(/this build has no K.*remove "k"/);
  });

  it('refuses a manifest that does not fit the relay limit, naming the fix (never the revocation text)', () => {
    const { admin, body, document } = setup();
    // 256 entries of 16 long topics: valid for the manifest, far over 64 KiB once sealed.
    const topics = Array.from({ length: 16 }, (_, i) => `topic-${String(i).padStart(2, '0')}-${'x'.repeat(50)}`);
    const rights = Array.from({ length: 256 }, (_, i) => ({ receiver: SELF, origin: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, topics }));
    const signed = signMessageRights({ ...body, rights }, admin.privateKeyPkcs8);
    expect(() => document(signed)).toThrow(/message-rights manifest.*256 entries.*limit 65536.*machine admin message-rights remove/s);
  });

  it('an envelope of a kind this build does not know is refused as a newer sender, with the update fix (what an older build says of this kind)', () => {
    const { admin, machine } = setup();
    const inner = { v: 2, kind: 'message-rights-v2', to: SELF, id: documentId('x'), issuedAt: NOW - 10, expiresAt: NOW + 1000, payload: { sealed: 'c2VhbGVk' } };
    const signed = { body: inner, signature: signDocument('machine/document/v2', inner as unknown as Json, admin.privateKeyPkcs8) };
    const r = verifyDocumentEnvelope(signed, { adminPublicKey: admin.publicKey, selfUuid: SELF, now: NOW });
    expect(r).toMatchObject({ ok: false, reason: 'unknown-kind', signed: true });
    expect((r as { message: string }).message).toMatch(/does not know the document kind.*machine cli update/);
    expect(machine.publicKey).toBeTruthy();
  });
});
