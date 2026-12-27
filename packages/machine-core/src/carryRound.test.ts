import { describe, expect, it } from 'vitest';
import type { Json } from './canonical.js';
import { CARRY_MAX_PER_ADDRESSEE, CarryStore } from './carry.js';
import { buildCarryAck, type CarryAck } from './carryAck.js';
import { CARRY_ROUND_MAX_PUSH, CARRY_ROUND_MAX_WANT, carryHaveFor, planCarryRound, selectPush, selectWant } from './carryRound.js';
import { parseCarryHave } from './carryWire.js';
import { DOCUMENT_DOMAIN_V2, documentId, type SignedDocument } from './document.js';
import { generateSigningKeyPair } from './keys.js';
import { signDocument } from './signed.js';

const NOW = 1_800_000_000;
const SELF = '99999999-9999-4999-8999-999999999999';
const PEER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const THIRD = '33333333-3333-4333-8333-333333333333';
const admin = generateSigningKeyPair();
const peerKey = generateSigningKeyPair();
const otherKey = generateSigningKeyPair();
const ctx = { adminPublicKey: admin.publicKey, now: NOW };
const idOf = (n: number): string => documentId(`round:${n}`);
const identityKeyOf = (u: string): string | undefined => (u === PEER ? peerKey.publicKey : u === OTHER ? otherKey.publicKey : undefined);

function doc(over: { to?: string; n?: number; issuedAt?: number } = {}): SignedDocument {
  const body = {
    v: 2,
    kind: 'policy',
    to: over.to ?? OTHER,
    id: idOf(over.n ?? 1),
    issuedAt: over.issuedAt ?? NOW - 10,
    expiresAt: NOW + 1000,
    payload: { sealed: 'c2VhbGVk' },
  };
  return { body, signature: signDocument(DOCUMENT_DOMAIN_V2, body as unknown as Json, admin.privateKeyPkcs8) } as unknown as SignedDocument;
}

const make = (revoked: string[] = []) => new CarryStore({ isKnownAddressee: () => true, isRevokedAddressee: (u) => revoked.includes(u), now: () => NOW });
const ack = (n: number, to: string, key: { privateKeyPkcs8: Uint8Array }): CarryAck => buildCarryAck({ id: idOf(n), to, outcome: 'installed', exp: NOW + 1000 }, key.privateKeyPkcs8);
const empty = { held: [] as string[], acks: [] as CarryAck[] };
const plan = (store: CarryStore, theirHave = empty, over: { isRevokedPeer?: boolean } = {}) =>
  planCarryRound({ store, peer: PEER, isRevokedPeer: over.isRevokedPeer ?? false, theirHave, identityKeyOf });

describe('carry round planner', () => {
  it('pushes at most 32, addressee-self first, never to a revoked peer', () => {
    expect([CARRY_ROUND_MAX_PUSH, CARRY_ROUND_MAX_WANT]).toEqual([32, 32]);
    const s = make();
    // 60 documents for two other machines (32 + 28), three for the peer, older than all the others.
    for (let i = 0; i < 32; i++) s.put(doc({ to: OTHER, n: 100 + i, issuedAt: NOW - 100 + i }), ctx);
    for (let i = 0; i < 28; i++) s.put(doc({ to: THIRD, n: 200 + i, issuedAt: NOW - 100 + i }), ctx);
    for (let i = 0; i < 3; i++) s.put(doc({ to: PEER, n: 300 + i, issuedAt: NOW - 500 + i }), ctx);
    const p = plan(s);
    if (p.status !== 'planned') {
      throw new Error('expected a plan');
    }
    expect(p.push.length).toBe(32);
    expect(p.truncated.push).toBe(true);
    // The addressee is served first, whatever its age.
    expect(p.push.slice(0, 3).map((x) => x.to)).toEqual([PEER, PEER, PEER]);
    expect(p.push.slice(0, 3).every((x) => x.frame.type === 'deliver-document')).toBe(true);
    expect(p.push.slice(3).every((x) => x.frame.type === 'carry-put')).toBe(true);
    expect(new Set(p.push.map((x) => x.id)).size).toBe(32);

    const refused = plan(s, empty, { isRevokedPeer: true });
    expect(refused.status).toBe('refused');
    if (refused.status === 'refused') {
      expect(refused.reason).toBe('revoked-peer');
      expect(refused.message).toContain(PEER);
      expect(refused.message).toMatch(/revoked/);
    }
  });

  it('does not push what the peer holds or what an ack of its addressee covers, and not what is revoked here', () => {
    const s = make([THIRD]);
    s.put(doc({ to: OTHER, n: 1 }), ctx);
    s.put(doc({ to: OTHER, n: 2 }), ctx);
    s.put(doc({ to: OTHER, n: 3 }), ctx);
    s.put(doc({ to: THIRD, n: 4 }), ctx);
    const p = plan(s, { held: [idOf(1)], acks: [ack(2, OTHER, otherKey)] });
    if (p.status !== 'planned') {
      throw new Error('expected a plan');
    }
    // 1: the peer holds it. 2: the addressee acked it (the copy is dropped here). 4: addressee revoked, held and never offered.
    expect(p.push.map((x) => x.id)).toEqual([idOf(3)]);
    expect(s.has(idOf(2))).toBe(false);
    expect(s.has(idOf(4))).toBe(true);
    expect(p.acks.dropped).toBe(1);
  });

  it('applies the peer acks to the store: verified drop, unknown or forged ones reported and ignored', () => {
    const s = make();
    s.put(doc({ to: OTHER, n: 1 }), ctx);
    s.put(doc({ to: OTHER, n: 2 }), ctx);
    s.put(doc({ to: THIRD, n: 3 }), ctx);
    const forged = ack(2, OTHER, peerKey);
    const unknown = ack(3, THIRD, otherKey);
    const p = plan(s, { held: [], acks: [ack(1, OTHER, otherKey), forged, unknown] });
    if (p.status !== 'planned') {
      throw new Error('expected a plan');
    }
    expect(p.acks).toMatchObject({ dropped: 1, tombstoned: 0 });
    expect(p.acks.ignored.map((i) => i.reason).sort()).toEqual(['invalid', 'unverifiable']);
    expect(p.acks.ignored.every((i) => i.message.length > 20)).toBe(true);
    expect(s.has(idOf(1))).toBe(false);
    expect(s.has(idOf(2))).toBe(true);
    expect(s.has(idOf(3))).toBe(true);
  });

  it('a document acked for another addressee with the same id is still pushed', () => {
    const s = make();
    s.put(doc({ to: THIRD, n: 1 }), ctx);
    const p = plan(s, { held: [], acks: [ack(1, OTHER, otherKey)] });
    if (p.status !== 'planned') {
      throw new Error('expected a plan');
    }
    expect(p.push.map((x) => x.id)).toEqual([idOf(1)]);
  });

  it('wants the ids it lacks, in the order the peer listed them, at most 32', () => {
    const s = make();
    s.put(doc({ n: 1 }), ctx);
    const ids = Array.from({ length: 40 }, (_, i) => idOf(1000 + i));
    const p = plan(s, { held: [idOf(1), ...ids], acks: [] });
    if (p.status !== 'planned') {
      throw new Error('expected a plan');
    }
    expect(p.want).toEqual(ids.slice(0, 32));
    expect(p.truncated.want).toBe(true);
  });

  it('does not want what is held, acked here, evicted here, or tombstoned by an ack the peer just sent', () => {
    const s = make();
    s.put(doc({ n: 1 }), ctx);
    s.applyAck(ack(2, OTHER, otherKey), identityKeyOf);
    // Fill past the per-addressee cap so the oldest id is evicted and remembered.
    for (let i = 0; i < CARRY_MAX_PER_ADDRESSEE + 1; i++) s.put(doc({ to: THIRD, n: 500 + i, issuedAt: NOW - 400 + i }), ctx);
    const evicted = s.evictedIds();
    expect(evicted.length).toBe(1);
    const p = plan(s, { held: [idOf(1), idOf(2), evicted[0]!, idOf(3), idOf(4)], acks: [ack(4, OTHER, otherKey)] });
    if (p.status !== 'planned') {
      throw new Error('expected a plan');
    }
    expect(p.want).toEqual([idOf(3)]);
  });

  it('plans nothing for two empty stores, and says so with empty lists', () => {
    const p = plan(make());
    expect(p).toMatchObject({ status: 'planned', push: [], want: [], truncated: { push: false, want: false } });
  });

  it('is deterministic: the same input gives the same plan', () => {
    const build = () => {
      const s = make();
      for (let i = 0; i < 10; i++) s.put(doc({ to: i % 2 ? OTHER : PEER, n: i, issuedAt: NOW - 50 + (i % 3) }), ctx);
      return plan(s, { held: [idOf(4)], acks: [] });
    };
    expect(JSON.stringify(build())).toBe(JSON.stringify(build()));
  });
});

describe('carryHaveFor: our carry-have frame', () => {
  it('lists the documents addressed to the peer first, then the most recent; within the wire caps', () => {
    const s = make();
    for (let i = 0; i < 100; i++) s.put(doc({ to: i % 2 ? OTHER : THIRD, n: i, issuedAt: NOW - 1000 + i }), ctx);
    // A document for the peer that is older than everything else.
    s.put(doc({ to: PEER, n: 900, issuedAt: NOW - 5000 }), ctx);
    const frame = carryHaveFor(s, PEER);
    expect(frame.type).toBe('carry-have');
    expect(frame.held[0]).toBe(idOf(900));
    // 32 per addressee are kept: 32 for OTHER, 32 for THIRD, 1 for the peer.
    expect(frame.held.length).toBe(65);
    expect(parseCarryHave(frame)).toMatchObject({ ok: true });
  });

  it('keeps 128 ids with the peer documents first when the store holds more, and never lists a revoked addressee', () => {
    const s = make([THIRD]);
    for (let i = 0; i < 32; i++) s.put(doc({ to: THIRD, n: 2000 + i }), ctx);
    for (let i = 0; i < 32; i++) s.put(doc({ to: OTHER, n: 3000 + i, issuedAt: NOW - 100 + i }), ctx);
    const other2 = '44444444-4444-4444-8444-444444444444';
    for (let i = 0; i < 32; i++) s.put(doc({ to: other2, n: 4000 + i, issuedAt: NOW - 90 + i }), ctx);
    const other3 = '55555555-5555-4555-8555-555555555555';
    for (let i = 0; i < 32; i++) s.put(doc({ to: other3, n: 5000 + i, issuedAt: NOW - 80 + i }), ctx);
    const other4 = '66666666-6666-4666-8666-666666666666';
    for (let i = 0; i < 32; i++) s.put(doc({ to: other4, n: 6000 + i, issuedAt: NOW - 70 + i }), ctx);
    s.put(doc({ to: PEER, n: 7000, issuedAt: NOW - 9000 }), ctx);
    const frame = carryHaveFor(s, PEER);
    expect(frame.held.length).toBe(128);
    expect(frame.held[0]).toBe(idOf(7000));
    expect(frame.held.some((id) => id === idOf(2000))).toBe(false);
    expect(parseCarryHave(frame)).toMatchObject({ ok: true });
  });

  it('carries the signed acks of the store', () => {
    const s = make();
    s.applyAck(ack(1, OTHER, otherKey), identityKeyOf);
    expect(carryHaveFor(s, PEER).acks.map((a) => a.id)).toEqual([idOf(1)]);
  });
});

describe('selectPush / selectWant (pure selection shared with the replication oracle)', () => {
  const views = [
    { id: 'b', to: OTHER, issuedAt: 5 },
    { id: 'a', to: OTHER, issuedAt: 5 },
    { id: 'c', to: PEER, issuedAt: 9 },
    { id: 'd', to: THIRD, issuedAt: 1 },
  ];
  it('orders: the peer first, then oldest issuedAt, then id', () => {
    expect(selectPush({ peer: PEER, local: views, peerHeld: new Set(), peerAcked: [], max: 32 }).selected.map((v) => v.id)).toEqual(['c', 'd', 'a', 'b']);
  });
  it('rejects a cap that is not a positive integer (a caller bug is loud)', () => {
    expect(() => selectPush({ peer: PEER, local: views, peerHeld: new Set(), peerAcked: [], max: 0 })).toThrow(/max/);
    expect(() => selectWant({ peerHeld: [], lacks: () => true, max: 1.5 })).toThrow(/max/);
  });
});
