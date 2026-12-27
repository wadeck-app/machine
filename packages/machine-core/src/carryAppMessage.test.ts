import { describe, expect, it } from 'vitest';
import { APP_MESSAGE_DOMAIN, buildAppMessage, verifyAppMessage, type SignedAppMessage } from './appMessage.js';
import { CarryStore, type CarryStoreOptions } from './carry.js';
import { carryAppMessageOptions, CARRY_APP_MESSAGE_KIND, CARRY_APP_MESSAGE_MAX_PER_ORIGIN } from './carryAppMessage.js';
import type { Json } from './canonical.js';
import { DOCUMENT_DOMAIN_V2, DOCUMENT_SKEW_SECONDS, documentId, type SignedDocument } from './document.js';
import { generateSigningKeyPair } from './keys.js';
import { signDocument } from './signed.js';

// distributed-mode.md 6.1 'Offline outbox': an online third machine holds a sealed app-message for an offline addressee. Core only: the carrier checks the
// envelope (origin signature against the injected registration), never opens the payload, and keeps the message as an unprotected, first-evicted kind.

const NOW = 1_800_000_000;
const ORIGIN = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const ORIGIN2 = '4e7b5bed-51d4-4a6e-96c7-3456789abcde';
const ADDRESSEE = '2c5f39cb-3fb2-4e4c-b4a5-123456789abc';
const origin = generateSigningKeyPair();
const origin2 = generateSigningKeyPair();
const addressee = generateSigningKeyPair();
const admin = generateSigningKeyPair();
const ctx = { adminPublicKey: admin.publicKey, now: NOW };

const keys: Record<string, string> = { [ORIGIN]: origin.publicKey, [ORIGIN2]: origin2.publicKey };
let revoked = new Set<string>();

const msg = (extra: Record<string, unknown> = {}, from = ORIGIN, key = origin): SignedAppMessage =>
  buildAppMessage({ origin: from, originPrivateKeyPkcs8: key.privateKeyPkcs8, to: ADDRESSEE, recipientIdentityPublicKey: addressee.publicKey, topic: 'task.claimed', payload: new TextEncoder().encode('secret payload'), now: NOW, ...extra });

const make = (extra: Partial<CarryStoreOptions> = {}, maxPerOrigin?: number): CarryStore => {
  revoked = new Set();
  const rules = carryAppMessageOptions({ resolveOrigin: (u) => (keys[u] === undefined ? undefined : { publicKey: keys[u]!, serial: 1 }), isRevoked: (u) => revoked.has(u), ...(maxPerOrigin === undefined ? {} : { maxPerOrigin }) });
  return new CarryStore({ isKnownAddressee: () => true, now: () => NOW, ...rules, ...extra });
};

const adminDoc = (n: number, kind: string, issuedAt: number): SignedDocument => {
  const body = { v: 2, kind, to: ADDRESSEE, id: documentId(`am:${n}`), issuedAt, expiresAt: NOW + 1000, payload: { sealed: 'c2VhbGVk' } };
  return { body, signature: signDocument(DOCUMENT_DOMAIN_V2, body as unknown as Json, admin.privateKeyPkcs8) } as unknown as SignedDocument;
};

describe('carrier holds an app-message', () => {
  it('stores it as kind app-message, offers it, and the addressee verifies and opens it', () => {
    const s = make();
    const m = msg();
    expect(s.put(m, ctx)).toMatchObject({ status: 'stored', kind: CARRY_APP_MESSAGE_KIND, to: ADDRESSEE, id: m.body.id });
    expect(s.put(m, ctx)).toMatchObject({ status: 'duplicate' });
    const handed = s.get(m.body.id);
    expect(handed).toBe(m);
    const r = verifyAppMessage(handed, { selfUuid: ADDRESSEE, identityPrivateKeyPkcs8: addressee.privateKeyPkcs8, now: NOW, resolveOrigin: (u) => ({ publicKey: keys[u]!, serial: 1 }), isAllowed: () => true });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(new TextDecoder().decode(r.payload)).toBe('secret payload');
    }
  });

  it('still holds admin documents through the same store', () => {
    const s = make();
    expect(s.put(adminDoc(1, 'policy', NOW - 10), ctx)).toMatchObject({ status: 'stored', kind: 'policy' });
  });

  it('survives serialize and restore (re-verified)', () => {
    const a = make();
    a.put(msg(), ctx);
    const b = make();
    expect(b.restore(a.serialize(), ctx, () => undefined)).toMatchObject({ documents: 1, dropped: 0 });
  });

  it('never opens the payload: a carrier needs no key of the addressee and the plain text is not in the stored bytes', () => {
    const s = make();
    const m = msg();
    s.put(m, ctx);
    expect(JSON.stringify(s.serialize())).not.toContain('secret payload');
  });
});

describe('carrier refuses what it cannot vouch for', () => {
  it('an altered body (signature no longer matches the origin key)', () => {
    const m = msg();
    const forged = { body: { ...m.body, to: '5f8c6cfe-62e5-4b7f-a7d8-456789abcdef' }, signature: m.signature } as SignedAppMessage;
    const r = make().put(forged, ctx);
    expect(r).toMatchObject({ status: 'refused', reason: 'bad-signature' });
    expect((r as { message: string }).message).toMatch(ORIGIN);
  });

  it('a message signed by another key than the registered one of its origin', () => {
    expect(make().put(msg({}, ORIGIN, origin2), ctx)).toMatchObject({ status: 'refused', reason: 'bad-signature' });
  });

  it('an unknown origin, naming the fix', () => {
    const stranger = '6a9d7d0f-73f6-4c80-b8e9-56789abcdef0';
    const r = make().put(msg({ origin: stranger }, stranger), ctx);
    expect(r).toMatchObject({ status: 'refused', reason: 'unknown-origin' });
    expect((r as { message: string }).message).toMatch(/registration|registered/);
  });

  it('a revoked origin', () => {
    const s = make();
    revoked.add(ORIGIN);
    expect(s.put(msg(), ctx)).toMatchObject({ status: 'refused', reason: 'revoked' });
    expect(s.count()).toBe(0);
  });

  it('an expired message (past notAfter plus the skew)', () => {
    const old = msg({ now: NOW - 1000, lifetimeSeconds: 100 });
    expect(make().put(old, ctx)).toMatchObject({ status: 'refused', reason: 'expired' });
    const edge = msg({ now: NOW - 100 - DOCUMENT_SKEW_SECONDS, lifetimeSeconds: 100 });
    expect(make().put(edge, ctx)).toMatchObject({ status: 'stored' });
  });

  it('a message dated in the future', () => {
    expect(make().put(msg({ now: NOW + 3600 }), ctx)).toMatchObject({ status: 'refused', reason: 'not-yet-valid' });
  });

  it('a message that is too large, without parsing further', () => {
    const m = msg();
    const big = { body: { ...m.body, payload: { sealed: 'A'.repeat(40 * 1024) } }, signature: m.signature };
    expect(make().put(big, ctx)).toMatchObject({ status: 'refused', reason: 'too-large' });
  });

  it('a plaintext payload and a malformed shape', () => {
    const m = msg();
    // Correctly signed by the origin, but the payload is clear text.
    const clearBody = { ...m.body, payload: 'clear' } as unknown as Json;
    const clear = { body: clearBody, signature: signDocument(APP_MESSAGE_DOMAIN, clearBody, origin.privateKeyPkcs8) };
    expect(make().put(clear, ctx)).toMatchObject({ status: 'refused', reason: 'not-sealed' });
    expect(make().put({ body: { ...m.body, extra: 1 }, signature: m.signature }, ctx)).toMatchObject({ status: 'refused', reason: 'malformed' });
    expect(make().put({ body: { ...m.body, to: 'nobody' }, signature: m.signature }, ctx)).toMatchObject({ status: 'refused', reason: 'malformed' });
    expect(make().put('x', ctx)).toMatchObject({ status: 'refused' });
  });

  it('a carrier cannot alter the payload: altered sealed bytes pass nothing at the addressee', () => {
    const s = make();
    const m = msg();
    s.put(m, ctx);
    const sealed = m.body.payload.sealed;
    const flipped = sealed.slice(0, 10) + (sealed[10] === 'A' ? 'B' : 'A') + sealed.slice(11);
    // Re-signing is impossible for the carrier; the altered copy keeps the old signature.
    const tampered = { body: { ...m.body, payload: { sealed: flipped } }, signature: m.signature };
    expect(make().put(tampered, ctx)).toMatchObject({ status: 'refused', reason: 'bad-signature' });
    expect(verifyAppMessage(tampered, { selfUuid: ADDRESSEE, identityPrivateKeyPkcs8: addressee.privateKeyPkcs8, now: NOW, resolveOrigin: (u) => ({ publicKey: keys[u]!, serial: 1 }), isAllowed: () => true })).toMatchObject({ ok: false, reason: 'bad-signature' });
  });
});

describe('carrier quotas and eviction', () => {
  it('a per-origin quota refuses with the cause and the fix; another origin is unaffected', () => {
    const s = make({}, 2);
    const first = msg({ idempotencyKey: 'a' });
    expect(s.put(first, ctx)).toMatchObject({ status: 'stored' });
    expect(s.put(msg({ idempotencyKey: 'b' }), ctx)).toMatchObject({ status: 'stored' });
    const r = s.put(msg({ idempotencyKey: 'c' }), ctx);
    expect(r).toMatchObject({ status: 'refused', reason: 'origin-quota' });
    expect((r as { message: string }).message).toMatch(new RegExp(`${ORIGIN}.*2|2.*${ORIGIN}`));
    expect((r as { message: string }).message).toMatch(/retry|until|ack|another carrier/i);
    expect(s.count()).toBe(2);
    expect(s.evictedIds()).toEqual([]);
    expect(s.put(msg({ idempotencyKey: 'd' }, ORIGIN2, origin2), ctx)).toMatchObject({ status: 'stored' });
    // A replay of a held message is a duplicate, not a quota refusal.
    expect(s.put(first, ctx)).toMatchObject({ status: 'duplicate' });
  });

  it('the default per-origin quota is the documented constant', () => {
    expect(CARRY_APP_MESSAGE_MAX_PER_ORIGIN).toBe(16);
    const s = make();
    for (let i = 0; i < CARRY_APP_MESSAGE_MAX_PER_ORIGIN; i += 1) expect(s.put(msg({ idempotencyKey: `k${i}` }), ctx)).toMatchObject({ status: 'stored' });
    expect(s.put(msg({ idempotencyKey: 'over' }), ctx)).toMatchObject({ status: 'refused', reason: 'origin-quota' });
  });

  it('app-messages are evicted before any admin document, even a newer message and an older document', () => {
    const s = make({ caps: { documents: 3 } });
    s.put(adminDoc(1, 'revocation', NOW - 900), ctx);
    s.put(adminDoc(2, 'policy', NOW - 800), ctx);
    const m = msg();
    s.put(m, ctx);
    expect(s.count()).toBe(3);
    // A new admin document into the full store pushes the message out, not the older policy.
    expect(s.put(adminDoc(3, 'policy', NOW - 700), ctx)).toMatchObject({ status: 'stored' });
    expect([s.has(documentId('am:1')), s.has(documentId('am:2')), s.has(documentId('am:3')), s.has(m.body.id)]).toEqual([true, true, true, false]);
  });

  it('a new app-message never pushes out an admin document: a store full of them refuses it with quota', () => {
    const s = make({ caps: { documents: 2 } });
    s.put(adminDoc(1, 'revocation', NOW - 900), ctx);
    s.put(adminDoc(2, 'policy', NOW - 800), ctx);
    expect(s.put(msg(), ctx)).toMatchObject({ status: 'refused', reason: 'quota' });
    expect(s.has(documentId('am:1')) && s.has(documentId('am:2'))).toBe(true);
  });

  it('a revocation is kept over messages at the global quota', () => {
    const s = make({ caps: { documents: 2 } });
    s.put(msg({ idempotencyKey: 'a' }), ctx);
    s.put(msg({ idempotencyKey: 'b' }), ctx);
    expect(s.put(adminDoc(1, 'revocation', NOW - 10), ctx)).toMatchObject({ status: 'stored' });
    expect(s.has(documentId('am:1'))).toBe(true);
    expect(s.count()).toBe(2);
  });

  it('expires with the shared sweep rule', () => {
    let now = NOW;
    const s = make({ now: () => now });
    s.put(msg({ lifetimeSeconds: 100 }), ctx);
    now = NOW + 100 + DOCUMENT_SKEW_SECONDS + 1;
    expect(s.sweep()).toEqual({ expired: 1 });
  });
});
