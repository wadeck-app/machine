import { describe, expect, it } from 'vitest';
import { canonicalize, type Json } from './canonical.js';
import { DOCUMENT_RETENTION_SECONDS, DOCUMENT_SKEW_SECONDS } from './document.js';
import { generateSigningKeyPair } from './keys.js';
import { sealTo } from './seal.js';
import { signDocument } from './signed.js';
import {
  APP_MESSAGE_DOMAIN,
  APP_MESSAGE_MAX_PAYLOAD_BYTES,
  LOG_MESSAGE_MAX_PAYLOAD_BYTES,
  appMessageSealContext,
  buildAppMessage,
  newAppMessageId,
  signAppMessageAck,
  verifyAppMessage,
  verifyAppMessageAck,
  type AppMessageVerifyContext,
  type SignedAppMessage,
} from './appMessage.js';

// distributed-mode.md 6.1 / plan step 1: the `app-message` envelope. Signed by the ORIGIN MACHINE key (not the admin key), sealed to the addressee,
// and it never grants a right: the receiver's injected predicate authorizes (origin, topic).

const ORIGIN = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const ADDRESSEE = '2c5f39cb-3fb2-4e4c-b4a5-123456789abc';
const OTHER = '3d6a4adc-40c3-4f5d-85b6-23456789abcd';
const NOW = 1_800_000_000;
const origin = generateSigningKeyPair();
const addressee = generateSigningKeyPair();
const other = generateSigningKeyPair();
const payload = new TextEncoder().encode('hello');

const build = (extra: Record<string, unknown> = {}) =>
  buildAppMessage({ origin: ORIGIN, originPrivateKeyPkcs8: origin.privateKeyPkcs8, to: ADDRESSEE, recipientIdentityPublicKey: addressee.publicKey, topic: 'task.claimed', payload, now: NOW, ...extra });

const ctx = (extra: Partial<AppMessageVerifyContext> = {}): AppMessageVerifyContext => ({
  selfUuid: ADDRESSEE,
  identityPrivateKeyPkcs8: addressee.privateKeyPkcs8,
  now: NOW,
  resolveOrigin: (uuid) => (uuid === ORIGIN ? { publicKey: origin.publicKey, serial: 1 } : undefined),
  isAllowed: () => true,
  ...extra,
});

// A message signed correctly by the origin key but with a payload that is NOT sealed (the relay could read it).
function unsealed(): SignedAppMessage {
  const good = build();
  const body = { ...good.body, payload: { clear: 'aGVsbG8' } } as unknown as Json;
  return { body, signature: signDocument(APP_MESSAGE_DOMAIN, body, origin.privateKeyPkcs8) } as unknown as SignedAppMessage;
}

describe('app-message envelope', () => {
  it('refuses a message that is not sealed to its addressee', () => {
    const r = verifyAppMessage(unsealed(), ctx());
    expect(r).toMatchObject({ ok: false, reason: 'not-sealed' });
    expect(r.ok === false && r.message).toContain('plaintext');
  });

  it('refuses a message sealed to ANOTHER machine (cannot-open)', () => {
    const forOther = buildAppMessage({ origin: ORIGIN, originPrivateKeyPkcs8: origin.privateKeyPkcs8, to: ADDRESSEE, recipientIdentityPublicKey: other.publicKey, topic: 'task.claimed', payload, now: NOW });
    expect(verifyAppMessage(forOther, ctx())).toMatchObject({ ok: false, reason: 'cannot-open' });
  });

  it('accepts a good message and returns the opened payload, origin, topic and id', () => {
    const r = verifyAppMessage(build(), ctx());
    expect(r.ok).toBe(true);
    if (!r.ok) {
      return;
    }
    expect(Buffer.from(r.payload).toString()).toBe('hello');
    expect(r).toMatchObject({ origin: ORIGIN, topic: 'task.claimed' });
    expect(r.id.startsWith(`${ORIGIN}:`)).toBe(true);
  });

  it('refuses a bad signature (altered topic) and a signature by the ADMIN-style other key', () => {
    const m = build();
    const altered = { ...m, body: { ...m.body, topic: 'other.topic' } };
    expect(verifyAppMessage(altered, ctx())).toMatchObject({ ok: false, reason: 'bad-signature' });
    const forged = buildAppMessage({ origin: ORIGIN, originPrivateKeyPkcs8: other.privateKeyPkcs8, to: ADDRESSEE, recipientIdentityPublicKey: addressee.publicKey, topic: 'task.claimed', payload, now: NOW });
    expect(verifyAppMessage(forged, ctx())).toMatchObject({ ok: false, reason: 'bad-signature' });
  });

  it('refuses a message addressed to another machine', () => {
    expect(verifyAppMessage(build(), ctx({ selfUuid: OTHER }))).toMatchObject({ ok: false, reason: 'wrong-recipient' });
  });

  it('refuses an unknown or revoked origin', () => {
    expect(verifyAppMessage(build(), ctx({ resolveOrigin: () => undefined }))).toMatchObject({ ok: false, reason: 'unknown-origin' });
    expect(verifyAppMessage(build(), ctx({ isRevoked: (uuid, serial) => uuid === ORIGIN && serial === 1 }))).toMatchObject({ ok: false, reason: 'revoked' });
  });

  it('refuses an id that does not start with the origin uuid (an origin cannot squat another id space)', () => {
    const body = { ...build().body, id: `${OTHER}:abcdefghijklmnopqrstuv` } as unknown as Json;
    const m = { body, signature: signDocument(APP_MESSAGE_DOMAIN, body, origin.privateKeyPkcs8) } as unknown as SignedAppMessage;
    expect(verifyAppMessage(m, ctx())).toMatchObject({ ok: false, reason: 'malformed' });
  });

  it('time window: expired beyond the skew, not-yet-valid beyond the leeway, same rules as documents', () => {
    const m = build({ lifetimeSeconds: 600 });
    expect(verifyAppMessage(m, ctx({ now: NOW + 600 + DOCUMENT_SKEW_SECONDS }))).toMatchObject({ ok: true });
    expect(verifyAppMessage(m, ctx({ now: NOW + 600 + DOCUMENT_SKEW_SECONDS + 1 }))).toMatchObject({ ok: false, reason: 'expired' });
    expect(verifyAppMessage(m, ctx({ now: NOW - 120 }))).toMatchObject({ ok: true });
    expect(verifyAppMessage(m, ctx({ now: NOW - 121 }))).toMatchObject({ ok: false, reason: 'not-yet-valid' });
  });

  it('refuses a lifetime above 30 days at build and at verify', () => {
    expect(() => build({ lifetimeSeconds: DOCUMENT_RETENTION_SECONDS + 1 })).toThrow(/30 days/);
    const long = build({ lifetimeSeconds: DOCUMENT_RETENTION_SECONDS });
    const body = { ...long.body, notAfter: long.body.notAfter + 1 } as unknown as Json;
    const m = { body, signature: signDocument(APP_MESSAGE_DOMAIN, body, origin.privateKeyPkcs8) } as unknown as SignedAppMessage;
    expect(verifyAppMessage(m, ctx())).toMatchObject({ ok: false, reason: 'lifetime-too-long' });
  });

  it('payload cap: refused at build, and at verify when the sealed payload is bigger than the cap', () => {
    expect(() => build({ payload: new Uint8Array(APP_MESSAGE_MAX_PAYLOAD_BYTES + 1) })).toThrow(/16384/);
    expect(verifyAppMessage(build({ payload: new Uint8Array(APP_MESSAGE_MAX_PAYLOAD_BYTES) }), ctx())).toMatchObject({ ok: true });
  });

  it('refuses a payload over the cap made by a sender that skipped the builder', () => {
    const big = new Uint8Array(APP_MESSAGE_MAX_PAYLOAD_BYTES + 1);
    const id = newAppMessageId(ORIGIN);
    const sealed = sealTo(addressee.publicKey, big, appMessageSealContext(ORIGIN, ADDRESSEE, id, 'task.claimed'));
    const body = { v: 1, id, origin: ORIGIN, to: ADDRESSEE, topic: 'task.claimed', issuedAt: NOW, notAfter: NOW + 600, payload: { sealed } } as unknown as Json;
    const m = { body, signature: signDocument(APP_MESSAGE_DOMAIN, body, origin.privateKeyPkcs8) } as unknown as SignedAppMessage;
    expect(verifyAppMessage(m, ctx())).toMatchObject({ ok: false, reason: 'too-large' });
  });

  it('a log topic that carries commands has its own, bounded cap; every other topic keeps 16 KiB', () => {
    const big = new Uint8Array(LOG_MESSAGE_MAX_PAYLOAD_BYTES);
    for (const topic of ['log-promise', 'log-accept', 'log-accepted', 'log-decide', 'log-entries']) {
      expect(verifyAppMessage(build({ topic, payload: big }), ctx())).toMatchObject({ ok: true });
      expect(() => build({ topic, payload: new Uint8Array(LOG_MESSAGE_MAX_PAYLOAD_BYTES + 1) })).toThrow(/262144/);
    }
    for (const topic of ['task.claimed', 'log-prepare', 'log-fetch', 'log-outcome', 'allow-sync']) {
      expect(() => build({ topic, payload: new Uint8Array(APP_MESSAGE_MAX_PAYLOAD_BYTES + 1) })).toThrow(/16384/);
    }
  });

  it('a big payload relabelled to a topic with the small cap is refused before anything else', () => {
    const m = build({ topic: 'log-entries', payload: new Uint8Array(100_000) });
    expect(verifyAppMessage({ ...m, body: { ...m.body, topic: 'task.claimed' } }, ctx())).toMatchObject({ ok: false, reason: 'too-large' });
  });

  it('topic not allowed: not-allowed, naming the origin, the topic and the way to allow it', () => {
    const asked: Array<[string, string]> = [];
    const r = verifyAppMessage(build(), ctx({ isAllowed: (o, t) => (asked.push([o, t]), false) }));
    expect(asked).toEqual([[ORIGIN, 'task.claimed']]);
    expect(r).toMatchObject({ ok: false, reason: 'not-allowed' });
    expect(r.ok === false && r.message).toContain(`machine admin message-rights allow task.claimed ${ORIGIN} `);
  });

  it('a valid message never calls the predicate before the signature is verified (no authorization oracle for junk)', () => {
    let called = 0;
    const m = build();
    verifyAppMessage({ ...m, signature: 'AAAA' }, ctx({ isAllowed: () => (called++, true) }));
    expect(called).toBe(0);
  });

  it('id: random per message, and the same idempotency key from the same origin gives the same id (hashed, never in clear)', () => {
    expect(build().body.id).not.toBe(build().body.id);
    const a = build({ idempotencyKey: 'task-42/claim' });
    const b = build({ idempotencyKey: 'task-42/claim' });
    const c = build({ idempotencyKey: 'task-43/claim' });
    expect(a.body.id).toBe(b.body.id);
    expect(a.body.id).not.toBe(c.body.id);
    expect(canonicalize(a as unknown as Json)).not.toContain('task-42');
  });

  it('no payload or topic secret in any failure message', () => {
    const secret = new TextEncoder().encode('S3CRET-PAYLOAD');
    const m = build({ payload: secret });
    for (const c of [ctx({ selfUuid: OTHER }), ctx({ now: NOW + 100_000 }), ctx({ isAllowed: () => false }), ctx({ resolveOrigin: () => undefined })]) {
      const r = verifyAppMessage(m, c);
      expect(JSON.stringify(r)).not.toContain('S3CRET');
    }
  });
});

describe('app-message ack (origin-verifiable)', () => {
  const m = build();
  it('is signed by the addressee identity key over the message id and origin; the origin verifies it', () => {
    const ack = signAppMessageAck({ messageId: m.body.id, origin: ORIGIN, by: ADDRESSEE, at: NOW }, addressee.privateKeyPkcs8);
    expect(verifyAppMessageAck(ack, { addresseePublicKey: addressee.publicKey, expectedMessageId: m.body.id })).toEqual({ ok: true });
  });
  it('refuses a forged ack, an ack for another message, a malformed object', () => {
    const forged = signAppMessageAck({ messageId: m.body.id, origin: ORIGIN, by: ADDRESSEE, at: NOW }, other.privateKeyPkcs8);
    expect(verifyAppMessageAck(forged, { addresseePublicKey: addressee.publicKey, expectedMessageId: m.body.id })).toMatchObject({ ok: false, reason: 'bad-signature' });
    const good = signAppMessageAck({ messageId: m.body.id, origin: ORIGIN, by: ADDRESSEE, at: NOW }, addressee.privateKeyPkcs8);
    expect(verifyAppMessageAck(good, { addresseePublicKey: addressee.publicKey, expectedMessageId: `${ORIGIN}:zzzzzzzzzzzzzzzzzzzzzz` })).toMatchObject({ ok: false, reason: 'wrong-message' });
    expect(verifyAppMessageAck({ nope: 1 }, { addresseePublicKey: addressee.publicKey, expectedMessageId: m.body.id })).toMatchObject({ ok: false, reason: 'malformed' });
  });
});
