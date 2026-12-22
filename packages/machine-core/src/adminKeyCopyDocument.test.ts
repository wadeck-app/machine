import { describe, expect, it } from 'vitest';
import { encryptAdminKey, type AdminKeyEnvelope } from './adminKey.js';
import {
  ADMIN_KEY_COPY_DOMAIN,
  ADMIN_KEY_COPY_LIFETIME_SECONDS,
  adminKeyCopyDocumentId,
  adminKeyCopyShortCode,
  buildAdminKeyCopyDocument,
  type AdminKeyCopyBody,
} from './adminKeyCopyDocument.js';
import type { Json } from './canonical.js';
import { buildDocument, DOCUMENT_KINDS, documentId, verifyDocument, verifyDocumentEnvelope } from './document.js';
import { generateSigningKeyPair, keyId } from './keys.js';
import { signDocument } from './signed.js';

// WP3 of admin-key-distribution.md (decision 177): the `admin-key-copy` document kind. Pure: no I/O, no passphrase is typed (the file stays encrypted).

const NOW = 1_800_000_000;
const SELF = '14695579-c70a-44ea-9831-5284c05ea5a2';
const OTHER = '22222222-2222-4222-8222-222222222222';
const SENDER = '33333333-3333-4333-8333-333333333333';
const STRONG = 'correct horse battery staple 7391';

function setup() {
  const admin = generateSigningKeyPair();
  const machine = generateSigningKeyPair();
  const file = encryptAdminKey(admin, STRONG, { hint: 'the staple phrase' });
  const build = (over: { to?: string; from?: string | null; file?: AdminKeyEnvelope; issuedAt?: number; expiresAt?: number; signer?: Uint8Array } = {}) =>
    buildAdminKeyCopyDocument(
      { to: over.to ?? SELF, from: over.from === undefined ? SENDER : over.from, file: over.file ?? file, issuedAt: over.issuedAt ?? NOW - 5, expiresAt: over.expiresAt ?? NOW + 1000, recipientIdentityPublicKey: machine.publicKey },
      over.signer ?? admin.privateKeyPkcs8,
    );
  const ctx = (over: Record<string, unknown> = {}) => ({ adminPublicKey: admin.publicKey, selfUuid: SELF, now: NOW, identityPrivateKeyPkcs8: machine.privateKeyPkcs8, ...over });
  // A document whose inner payload was assembled by hand (what a hostile or buggy sender could make): only the admin key signs the envelope.
  const raw = (payload: unknown, to = SELF) =>
    buildDocument({ kind: 'admin-key-copy', to, id: documentId('x'), issuedAt: NOW - 5, expiresAt: NOW + 1000, payload: payload as Json, recipientIdentityPublicKey: machine.publicKey }, admin.privateKeyPkcs8);
  return { admin, machine, file, build, ctx, raw };
}

describe('admin-key-copy document: accepted', () => {
  it('is one of the document kinds', () => {
    expect(DOCUMENT_KINDS).toContain('admin-key-copy');
  });

  it('the addressee opens it and gets the sender, the key id and the encrypted file unchanged', () => {
    const { admin, file, build, ctx } = setup();
    const verified = verifyDocument(build(), ctx());
    expect(verified).toMatchObject({ ok: true, kind: 'admin-key-copy', copy: { body: { v: 1, to: SELF, from: SENDER, adminKeyId: keyId(admin.publicKey), file } } });
  });

  it('a sender without an identity (from null) is accepted and kept as null', () => {
    const { build, ctx } = setup();
    expect(verifyDocument(build({ from: null }), ctx())).toMatchObject({ ok: true, copy: { body: { from: null } } });
  });

  it('travels sealed: the relay reads the type and the size, never the file, its public key or its hint', () => {
    const { admin, file, build } = setup();
    const text = JSON.stringify(build());
    expect(text).not.toContain(file.ciphertext);
    expect(text).not.toContain(admin.publicKey);
    expect(text).not.toContain('the staple phrase');
  });

  it('the envelope check alone (what the sender can verify) accepts it without opening it', () => {
    const { admin, build } = setup();
    expect(verifyDocumentEnvelope(build(), { adminPublicKey: admin.publicKey, selfUuid: SELF, now: NOW })).toMatchObject({ ok: true, kind: 'admin-key-copy' });
  });
});

describe('admin-key-copy document: refused', () => {
  it('a signature of another key on the envelope: bad-signature, nothing opened', () => {
    const { build, ctx } = setup();
    const stranger = generateSigningKeyPair();
    expect(verifyDocument(build({ signer: stranger.privateKeyPkcs8 }), ctx())).toMatchObject({ ok: false, reason: 'bad-signature' });
  });

  it('a document for another machine: wrong-recipient', () => {
    const { build, ctx } = setup();
    expect(verifyDocument(build({ to: OTHER }), ctx())).toMatchObject({ ok: false, reason: 'wrong-recipient' });
  });

  it('a wrong inner signature (another key) is invalid-payload and says signature', () => {
    const { admin, file, raw, ctx } = setup();
    const stranger = generateSigningKeyPair();
    const body: AdminKeyCopyBody = { v: 1, to: SELF, from: SENDER, adminKeyId: keyId(admin.publicKey), file };
    const verified = verifyDocument(raw({ body, signature: signDocument(ADMIN_KEY_COPY_DOMAIN, body as unknown as Json, stranger.privateKeyPkcs8) }), ctx());
    expect(verified).toMatchObject({ ok: false, reason: 'invalid-payload' });
    expect((verified as { message: string }).message).toMatch(/signature/);
  });

  it('an inner signature made under another domain (a policy signature) does not verify as a copy', () => {
    const { admin, file, raw, ctx } = setup();
    const body: AdminKeyCopyBody = { v: 1, to: SELF, from: SENDER, adminKeyId: keyId(admin.publicKey), file };
    expect(verifyDocument(raw({ body, signature: signDocument('machine/policy/v1', body as unknown as Json, admin.privateKeyPkcs8) }), ctx())).toMatchObject({ ok: false, reason: 'invalid-payload' });
  });

  it('an inner body addressed to another machine than the envelope: invalid-payload naming it', () => {
    const { admin, file, raw, ctx } = setup();
    const body: AdminKeyCopyBody = { v: 1, to: OTHER, from: SENDER, adminKeyId: keyId(admin.publicKey), file };
    const verified = verifyDocument(raw({ body, signature: signDocument(ADMIN_KEY_COPY_DOMAIN, body as unknown as Json, admin.privateKeyPkcs8) }), ctx());
    expect(verified).toMatchObject({ ok: false, reason: 'invalid-payload' });
    expect((verified as { message: string }).message).toContain(OTHER);
  });

  it('a file of ANOTHER admin key: invalid-payload, another network, nothing to store', () => {
    const { build, ctx } = setup();
    const foreign = encryptAdminKey(generateSigningKeyPair(), STRONG);
    const verified = verifyDocument(build({ file: foreign }), ctx());
    expect(verified).toMatchObject({ ok: false, reason: 'invalid-payload' });
    expect((verified as { message: string }).message).toMatch(/another network/);
  });

  it('a key id that is not the one of the pinned key: invalid-payload', () => {
    const { admin, file, raw, ctx } = setup();
    const body: AdminKeyCopyBody = { v: 1, to: SELF, from: SENDER, adminKeyId: keyId(generateSigningKeyPair().publicKey), file };
    const verified = verifyDocument(raw({ body, signature: signDocument(ADMIN_KEY_COPY_DOMAIN, body as unknown as Json, admin.privateKeyPkcs8) }), ctx());
    expect(verified).toMatchObject({ ok: false, reason: 'invalid-payload' });
    expect((verified as { message: string }).message).toMatch(/key id/);
  });

  it('expired: refused as expired', () => {
    const { build, ctx } = setup();
    expect(verifyDocument(build({ issuedAt: NOW - 5000, expiresAt: NOW - 2000 }), ctx())).toMatchObject({ ok: false, reason: 'expired' });
  });

  it('not yet valid: a clock far behind the sender is reported, not accepted', () => {
    const { build, ctx } = setup();
    expect(verifyDocument(build({ issuedAt: NOW + 100_000, expiresAt: NOW + 101_000 }), ctx())).toMatchObject({ ok: false, reason: 'not-yet-valid' });
  });

  it('a payload with an unknown field is refused at build time, naming the field', () => {
    const { admin, file, raw } = setup();
    const body = { v: 1, to: SELF, from: SENDER, adminKeyId: keyId(admin.publicKey), file, extra: 1 };
    expect(() => raw({ body, signature: 'AAAA' })).toThrow(/unknown field "extra"/);
  });

  it('a file with an extra field or above the size cap is refused at build time', () => {
    const { build, file } = setup();
    expect(() => build({ file: { ...file, extra: 'x' } as unknown as AdminKeyEnvelope })).toThrow(/unknown field "extra"/);
    expect(() => build({ file: { ...file, ciphertext: 'A'.repeat(3000) } })).toThrow(/larger than 2048 bytes/);
  });

  it('a lifetime beyond what the relay keeps is refused (the common rule of every kind)', () => {
    const { build } = setup();
    expect(() => build({ expiresAt: NOW + 40 * 86_400 })).toThrow(/30 days/);
  });
});

describe('admin-key-copy document: identity and replay', () => {
  it('the id is stable for the same addressee and file, so a re-send is idempotent', () => {
    const { file } = setup();
    expect(adminKeyCopyDocumentId(SELF, file)).toBe(adminKeyCopyDocumentId(SELF, { ...file }));
    expect(adminKeyCopyDocumentId(SELF, file)).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it('the id differs per addressee and per file (a re-encrypted file is a new copy)', () => {
    const { admin, file } = setup();
    expect(adminKeyCopyDocumentId(OTHER, file)).not.toBe(adminKeyCopyDocumentId(SELF, file));
    expect(adminKeyCopyDocumentId(SELF, encryptAdminKey(admin, STRONG))).not.toBe(adminKeyCopyDocumentId(SELF, file));
  });

  it('the lifetime constant is shorter than what the relay keeps', () => {
    expect(ADMIN_KEY_COPY_LIFETIME_SECONDS).toBeGreaterThan(0);
    expect(ADMIN_KEY_COPY_LIFETIME_SECONDS).toBeLessThanOrEqual(30 * 86_400);
  });
});

describe('admin-key-copy document: short code a person reads', () => {
  it('is 10 lowercase letters and digits (no - or _), from the same 16 bytes as the id', () => {
    // 16 zero bytes encode to base64url "AAAAAAAAAAAAAAAAAAAAAA" and to base32 "aaaaaaaa...".
    expect(adminKeyCopyShortCode('AAAAAAAAAAAAAAAAAAAAAA')).toBe('aaaaaaaaaa');
    // 0xff x16 is "_____________________w" in base64url; base32 of 0xff bytes is "7777...".
    expect(adminKeyCopyShortCode('_____________________w')).toBe('7777777777');
  });

  it('never contains - or _, for any id, and is stable', () => {
    const { file } = setup();
    const id = adminKeyCopyDocumentId(SELF, file);
    expect(adminKeyCopyShortCode(id)).toMatch(/^[a-z2-7]{10}$/);
    expect(adminKeyCopyShortCode(id)).toBe(adminKeyCopyShortCode(id));
    expect(adminKeyCopyShortCode(adminKeyCopyDocumentId(OTHER, file))).not.toBe(adminKeyCopyShortCode(id));
  });

  it('an id that is not 22 base64url characters still gets a stable code (hash of the text)', () => {
    expect(adminKeyCopyShortCode('not an id')).toMatch(/^[a-z2-7]{10}$/);
    expect(adminKeyCopyShortCode('not an id')).toBe(adminKeyCopyShortCode('not an id'));
  });
});
