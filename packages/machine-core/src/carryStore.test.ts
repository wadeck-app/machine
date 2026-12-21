import { describe, expect, it } from 'vitest';
import type { Json } from './canonical.js';
import { CARRY_MAX_ACKS, CARRY_MAX_EVICTED, CarryStore } from './carry.js';
import { buildCarryAck, type CarryAck } from './carryAck.js';
import { CARRY_HAVE_MAX_ACKS, CARRY_HAVE_MAX_HELD } from './carryWire.js';
import { DOCUMENT_DOMAIN_V2, DOCUMENT_SKEW_SECONDS, documentId, type SignedDocument } from './document.js';
import { generateSigningKeyPair } from './keys.js';
import { signDocument } from './signed.js';

const NOW = 1_800_000_000;
const D1 = '11111111-1111-4111-8111-111111111111';
const D2 = '22222222-2222-4222-8222-222222222222';
const admin = generateSigningKeyPair();
const id1 = generateSigningKeyPair();
const id2 = generateSigningKeyPair();
const intruder = generateSigningKeyPair();
const ctx = { adminPublicKey: admin.publicKey, now: NOW };
const idOf = (n: number): string => documentId(`store:${n}`);
const identityKeyOf = (u: string): string | undefined => (u === D1 ? id1.publicKey : u === D2 ? id2.publicKey : undefined);

function doc(over: { to?: string; id?: string; kind?: string; issuedAt?: number; expiresAt?: number } = {}): SignedDocument {
  const body = {
    v: 2,
    kind: over.kind ?? 'policy',
    to: over.to ?? D1,
    id: over.id ?? idOf(1),
    issuedAt: over.issuedAt ?? NOW - 10,
    expiresAt: over.expiresAt ?? NOW + 1000,
    payload: { sealed: 'c2VhbGVk' },
  };
  return { body, signature: signDocument(DOCUMENT_DOMAIN_V2, body as unknown as Json, admin.privateKeyPkcs8) } as unknown as SignedDocument;
}

const ackOf = (n: number, over: { to?: string; exp?: number; key?: { privateKeyPkcs8: Uint8Array }; outcome?: 'installed' | 'already-installed' | 'superseded' } = {}): CarryAck =>
  buildCarryAck({ id: idOf(n), to: over.to ?? D1, outcome: over.outcome ?? 'installed', exp: over.exp ?? NOW + 1000 }, (over.key ?? id1).privateKeyPkcs8);

const make = (options: { revoked?: string[]; now?: () => number } = {}) =>
  new CarryStore({ isKnownAddressee: () => true, isRevokedAddressee: (u) => (options.revoked ?? []).includes(u), now: options.now ?? (() => NOW) });

describe('CarryStore inventory, acks and tombstones', () => {
  it('inventory is capped 128/128 (the 128 most recent documents, the 128 most recent acks)', () => {
    const s = make();
    expect([CARRY_HAVE_MAX_HELD, CARRY_HAVE_MAX_ACKS]).toEqual([128, 128]);
    for (const to of [D1, D2]) for (let i = 0; i < 32; i++) s.put(doc({ to, id: idOf((to === D1 ? 0 : 1000) + i), issuedAt: NOW - 500 + i }), ctx);
    for (let i = 0; i < 100; i++) s.put(doc({ to: `aaaaaaa${i % 10}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`, id: idOf(2000 + i), issuedAt: NOW - 400 + i }), ctx);
    expect(s.count()).toBe(164);
    for (let i = 0; i < 200; i++) s.applyAck(ackOf(5000 + i), identityKeyOf);
    const inv = s.inventory();
    expect(inv.held.length).toBe(128);
    expect(inv.acks.length).toBe(128);
    expect(new Set(inv.held).size).toBe(128);
    // The most recent acks are the ones kept.
    expect(inv.acks.map((a) => a.id)).toContain(idOf(5199));
    expect(inv.acks.map((a) => a.id)).not.toContain(idOf(5000));
    // The most recent documents are listed first.
    expect(inv.held).toContain(idOf(2099));
  });

  it('an ack from a wrong signer is ignored: the copy stays and nothing is tombstoned', () => {
    const s = make();
    s.put(doc(), ctx);
    const r = s.applyAck(ackOf(1, { key: intruder }), identityKeyOf);
    expect(r).toMatchObject({ status: 'ignored', reason: 'invalid' });
    expect(s.has(idOf(1))).toBe(true);
    expect(s.acks()).toEqual([]);
  });

  it('an ack for an addressee this machine does not know is ignored as unverifiable', () => {
    const s = make();
    s.put(doc(), ctx);
    const r = s.applyAck(ackOf(1, { to: '33333333-3333-4333-8333-333333333333' }), identityKeyOf);
    expect(r).toMatchObject({ status: 'ignored', reason: 'unverifiable' });
    expect(s.has(idOf(1))).toBe(true);
  });

  it('a verified ack drops the copy and keeps a tombstone until the document expires (plus 2 skews)', () => {
    let now = NOW;
    const s = make({ now: () => now });
    s.put(doc({ expiresAt: NOW + 1000 }), ctx);
    const ack = ackOf(1, { exp: NOW + 1000 });
    expect(s.applyAck(ack, identityKeyOf)).toMatchObject({ status: 'dropped', id: idOf(1) });
    expect(s.has(idOf(1))).toBe(false);
    expect(s.acks()).toEqual([ack]);
    now = NOW + 1000 + 2 * DOCUMENT_SKEW_SECONDS;
    s.sweep();
    expect(s.acks().length).toBe(1);
    now += 1;
    s.sweep();
    expect(s.acks()).toEqual([]);
  });

  it('an ack for a document not held is still kept (it stops the copy from coming back)', () => {
    const s = make();
    expect(s.applyAck(ackOf(1), identityKeyOf)).toMatchObject({ status: 'tombstoned', id: idOf(1) });
    expect(s.acks().length).toBe(1);
  });

  it('the same ack twice is a duplicate, an ack already expired is ignored', () => {
    const s = make();
    const ack = ackOf(1);
    s.applyAck(ack, identityKeyOf);
    expect(s.applyAck(ack, identityKeyOf)).toMatchObject({ status: 'ignored', reason: 'duplicate' });
    expect(s.applyAck(ackOf(2, { exp: NOW - 1000 }), identityKeyOf)).toMatchObject({ status: 'ignored', reason: 'expired' });
  });

  it('an ack by one addressee never drops, tombstones or blocks the document of another addressee with the same id', () => {
    const s = make();
    s.put(doc({ to: D2, id: idOf(1) }), ctx);
    // D1 (a genuine registration) signs an ack for an id that is held for D2.
    expect(s.applyAck(ackOf(1, { to: D1 }), identityKeyOf)).toMatchObject({ status: 'tombstoned' });
    expect(s.has(idOf(1))).toBe(true);
    // D2's own ack is not shadowed by D1's tombstone, and then drops the copy.
    expect(s.applyAck(ackOf(1, { to: D2, key: id2 }), identityKeyOf)).toMatchObject({ status: 'dropped' });
    expect(s.has(idOf(1))).toBe(false);
    // D1's tombstone blocks only a document addressed to D1.
    expect(s.put(doc({ to: D1, id: idOf(1) }), ctx)).toMatchObject({ status: 'refused', reason: 'acked' });
  });

  it('a tombstoned id is not stored again, with a message naming the cause', () => {
    const s = make();
    s.applyAck(ackOf(1), identityKeyOf);
    const r = s.put(doc(), ctx);
    expect(r).toMatchObject({ status: 'refused', reason: 'acked', message: expect.stringContaining('acknowledged') });
    expect(s.count()).toBe(0);
  });

  it('keeps at most 256 acks: the oldest goes first', () => {
    const s = make();
    for (let i = 0; i < CARRY_MAX_ACKS + 5; i++) s.applyAck(ackOf(i), identityKeyOf);
    expect(s.acks().length).toBe(CARRY_MAX_ACKS);
    expect(s.acks().some((a) => a.id === idOf(0))).toBe(false);
    expect(s.acks().some((a) => a.id === idOf(CARRY_MAX_ACKS + 4))).toBe(true);
  });

  it('keeps at most 1024 evicted ids', () => {
    const s = make();
    expect(CARRY_MAX_EVICTED).toBe(1024);
    // Fill one addressee over its cap 1100 times: each put past 32 evicts one.
    for (let i = 0; i < 32 + 1100; i++) s.put(doc({ id: idOf(i), issuedAt: NOW - 3000 + i }), ctx);
    expect(s.evictedIds().length).toBe(CARRY_MAX_EVICTED);
  });

  it('never drops on "a newer document of the same kind": both policies stay held', () => {
    const s = make();
    s.put(doc({ id: idOf(1), kind: 'policy', issuedAt: NOW - 100 }), ctx);
    s.put(doc({ id: idOf(2), kind: 'policy', issuedAt: NOW - 10 }), ctx);
    s.put(doc({ id: idOf(3), kind: 'aliases', issuedAt: NOW - 5 }), ctx);
    expect(s.has(idOf(1))).toBe(true);
    expect(s.has(idOf(2))).toBe(true);
    expect(s.sweep()).toEqual({ expired: 0 });
    expect(s.count()).toBe(3);
  });

  it('a document for a revoked addressee is held but never offered, wanted or listed in the inventory', () => {
    const s = make({ revoked: [D2] });
    s.put(doc({ to: D1, id: idOf(1) }), ctx);
    s.put(doc({ to: D2, id: idOf(2) }), ctx);
    expect(s.count()).toBe(2);
    expect(s.has(idOf(2))).toBe(true);
    expect(s.offer().map((d) => d.body.id)).toEqual([idOf(1)]);
    expect(s.inventory().held).toEqual([idOf(1)]);
    expect(s.get(idOf(2))).toBeUndefined();
    expect(s.get(idOf(1))?.body.id).toBe(idOf(1));
    // And it is not purged.
    expect(s.sweep()).toEqual({ expired: 0 });
    expect(s.count()).toBe(2);
  });
});

describe('CarryStore serialize and restore', () => {
  it('serialize then restore gives back the documents, the acks and the evicted ids', () => {
    const a = make();
    a.put(doc({ id: idOf(1) }), ctx);
    a.put(doc({ id: idOf(2), to: D2 }), ctx);
    a.applyAck(ackOf(3), identityKeyOf);
    for (let i = 10; i < 10 + 33; i++) a.put(doc({ to: '44444444-4444-4444-8444-444444444444', id: idOf(i), issuedAt: NOW - 500 + i }), ctx);
    const data = JSON.parse(JSON.stringify(a.serialize()));
    const b = make();
    const report = b.restore(data, ctx, identityKeyOf);
    expect(report).toEqual({ documents: 34, acks: 1, dropped: 0, causes: [] });
    expect(b.list().map((d) => d.body.id).sort()).toEqual(a.list().map((d) => d.body.id).sort());
    expect(b.acks()).toEqual(a.acks());
    expect(b.evictedIds()).toEqual(a.evictedIds());
  });

  it('restore re-verifies every document and drops a tampered one with its count and cause', () => {
    const a = make();
    a.put(doc({ id: idOf(1) }), ctx);
    a.put(doc({ id: idOf(2) }), ctx);
    const data = JSON.parse(JSON.stringify(a.serialize())) as { documents: Array<{ body: { to: string; id: string } }> };
    const victim = data.documents.find((d) => d.body.id === idOf(2))!;
    victim.body.to = D2;
    const b = make();
    const report = b.restore(data, ctx, identityKeyOf);
    expect(report.documents).toBe(1);
    expect(report.dropped).toBe(1);
    expect(report.causes.join(' ')).toContain('bad-signature');
    expect(b.has(idOf(1))).toBe(true);
    expect(b.has(idOf(2))).toBe(false);
  });

  it('restore drops an expired document and an ack that no longer verifies, counting both', () => {
    const a = make();
    a.put(doc({ id: idOf(1), expiresAt: NOW + 50 }), ctx);
    a.applyAck(ackOf(7), identityKeyOf);
    const data = JSON.parse(JSON.stringify(a.serialize()));
    const later = { adminPublicKey: admin.publicKey, now: NOW + 200 };
    const b = make({ now: () => NOW + 200 });
    const report = b.restore(data, later, (u) => (u === D1 ? intruder.publicKey : undefined));
    expect(report.documents).toBe(0);
    expect(report.acks).toBe(0);
    expect(report.dropped).toBe(2);
    expect(report.causes.join(' ')).toMatch(/expired/);
  });

  it('restore of a document already acked in the same file drops the document (the tombstone wins)', () => {
    const a = make();
    a.put(doc({ id: idOf(1) }), ctx);
    const data = JSON.parse(JSON.stringify(a.serialize())) as { acks: unknown[] };
    data.acks.push(ackOf(1));
    const b = make();
    const report = b.restore(data, ctx, identityKeyOf);
    expect(report).toMatchObject({ documents: 0, acks: 1, dropped: 1 });
    expect(b.has(idOf(1))).toBe(false);
  });

  it('restore throws, naming the cause, when the data is not what serialize produced', () => {
    expect(() => make().restore(null, ctx, identityKeyOf)).toThrow(/carry store/);
    expect(() => make().restore({ documents: 'x', acks: [], evicted: [] }, ctx, identityKeyOf)).toThrow(/documents/);
    expect(() => make().restore({ documents: [], acks: {}, evicted: [] }, ctx, identityKeyOf)).toThrow(/acks/);
    expect(() => make().restore({ documents: [], acks: [], evicted: [['x']] }, ctx, identityKeyOf)).toThrow(/evicted/);
  });

  it('serialize carries sealed documents and signed acks only (no key, no plaintext field)', () => {
    const a = make();
    a.put(doc(), ctx);
    a.applyAck(ackOf(2), identityKeyOf);
    expect(Object.keys(a.serialize()).sort()).toEqual(['acks', 'documents', 'evicted']);
  });
});
