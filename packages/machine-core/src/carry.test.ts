import { describe, expect, it } from 'vitest';
import type { Json } from './canonical.js';
import {
  CARRY_MAX_BYTES,
  CARRY_MAX_DOCUMENTS,
  CARRY_MAX_PER_ADDRESSEE,
  CARRY_PUT_FRAME_BYTES,
  CarryStore,
  MAX_CARRY_PUTS_PER_MINUTE,
  buildCarryPut,
  checkCarriedDocument,
  parseCarryPut,
} from './carry.js';
import { DOCUMENT_DOMAIN_V2, MAX_DOCUMENT_BYTES, documentId, type SignedDocument } from './document.js';
import { generateSigningKeyPair } from './keys.js';
import { signDocument } from './signed.js';

const NOW = 1_800_000_000;
const D1 = '11111111-1111-4111-8111-111111111111';
const D2 = '22222222-2222-4222-8222-222222222222';
const D3 = '33333333-3333-4333-8333-333333333333';
const admin = generateSigningKeyPair();
const other = generateSigningKeyPair();

const idOf = (n: number): string => documentId(`test:${n}`);

interface Over {
  to?: string;
  id?: string;
  kind?: string;
  issuedAt?: number;
  expiresAt?: number;
  sealed?: string;
  key?: { privateKeyPkcs8: Uint8Array };
}

function doc(over: Over = {}): SignedDocument {
  const body = {
    v: 2,
    kind: over.kind ?? 'policy',
    to: over.to ?? D1,
    id: over.id ?? idOf(1),
    issuedAt: over.issuedAt ?? NOW - 10,
    expiresAt: over.expiresAt ?? NOW + 1000,
    payload: { sealed: over.sealed ?? 'c2VhbGVk' },
  };
  return { body, signature: signDocument(DOCUMENT_DOMAIN_V2, body as unknown as Json, (over.key ?? admin).privateKeyPkcs8) } as unknown as SignedDocument;
}

const ctx = { adminPublicKey: admin.publicKey, now: NOW };

describe('carry-put frame', () => {
  it('builds and parses the frame with strict fields', () => {
    const d = doc();
    expect(parseCarryPut(buildCarryPut(d))).toEqual({ ok: true, document: d });
  });

  it('refuses an unknown field, a wrong type, a non-object document and an oversized frame, each with a message', () => {
    const d = doc();
    expect(parseCarryPut({ ...buildCarryPut(d), extra: 1 })).toMatchObject({ ok: false, message: expect.stringContaining('unknown field "extra"') });
    expect(parseCarryPut({ type: 'carry-have', document: d })).toMatchObject({ ok: false });
    expect(parseCarryPut({ type: 'carry-put', document: 'x' })).toMatchObject({ ok: false, message: expect.stringContaining('signed document') });
    expect(parseCarryPut(null)).toMatchObject({ ok: false });
    expect(parseCarryPut([])).toMatchObject({ ok: false });
    const big = parseCarryPut({ type: 'carry-put', document: { body: {}, signature: 'x'.repeat(CARRY_PUT_FRAME_BYTES) } });
    expect(big).toMatchObject({ ok: false, message: expect.stringContaining(String(CARRY_PUT_FRAME_BYTES)) });
  });

  it('the frame cap is the relay document cap plus the frame fields, the rate is 30 per minute', () => {
    expect(CARRY_PUT_FRAME_BYTES).toBe(MAX_DOCUMENT_BYTES + 512);
    expect(MAX_CARRY_PUTS_PER_MINUTE).toBe(30);
    expect([CARRY_MAX_PER_ADDRESSEE, CARRY_MAX_DOCUMENTS, CARRY_MAX_BYTES]).toEqual([32, 256, 4 * 1024 * 1024]);
  });
});

describe('checkCarriedDocument (a carrier cannot open the payload: envelope checks only)', () => {
  it('accepts a document for ANY addressee signed by the pinned key', () => {
    const r = checkCarriedDocument(doc({ to: D2 }), ctx);
    expect(r).toMatchObject({ ok: true, kind: 'policy', to: D2, id: idOf(1) });
  });

  const refusals: Array<[string, unknown, string]> = [
    ['altered body', (() => { const d = doc(); (d.body as { kind: string }).kind = 'revocation'; return d; })(), 'bad-signature'],
    ['altered addressee', (() => { const d = doc(); (d.body as { to: string }).to = D2; return d; })(), 'bad-signature'],
    // The FIRST character carries 6 signature bits: changing it always changes the bytes (the last characters of a base64url signature hold unused bits, and the old
    // "last two characters become AA" left the signature unchanged for about 1 key in 256: windows CI of e86ab99).
    ['altered signature', (() => { const d = doc(); return { ...d, signature: (d.signature[0] === 'A' ? 'B' : 'A') + d.signature.slice(1) }; })(), 'bad-signature'],
    ['another admin key', doc({ key: other }), 'bad-signature'],
    ['expired', doc({ issuedAt: NOW - 2000, expiresAt: NOW - 1000 }), 'expired'],
    ['dated in the future', doc({ issuedAt: NOW + 100_000, expiresAt: NOW + 200_000 }), 'not-yet-valid'],
    ['id not canonical', doc({ id: 'short' }), 'malformed'],
    ['addressee not a uuid', doc({ to: 'not-a-uuid' }), 'malformed'],
    ['unsealed (plaintext object payload)', (() => { const d = doc(); const body = { ...d.body, payload: { policy: 1 } }; return { body, signature: signDocument(DOCUMENT_DOMAIN_V2, body as unknown as Json, admin.privateKeyPkcs8) }; })(), 'malformed'],
    ['version 1 plaintext envelope', (() => { const d = doc(); return { ...d, body: { ...d.body, v: 1 } }; })(), 'bad-signature'],
    ['more than 64 KiB', doc({ sealed: 'A'.repeat(MAX_DOCUMENT_BYTES) }), 'too-large'],
    ['not a document', 'x', 'malformed'],
  ];
  for (const [label, document, reason] of refusals) {
    it(`refuses ${label}`, () => {
      const r = checkCarriedDocument(document, ctx);
      expect(r).toMatchObject({ ok: false, reason });
      if (!r.ok) {
        expect(r.message.length).toBeGreaterThan(20);
      }
    });
  }
});

describe('CarryStore bounds', () => {
  const store = (known: string[] = [D1, D2, D3]) => new CarryStore({ isKnownAddressee: (u) => known.includes(u), now: () => NOW });

  it('stores a document and says duplicate for the same bytes; the same id with other bytes is refused (id-conflict)', () => {
    const s = store();
    const d = doc();
    expect(s.put(d, ctx)).toEqual({ status: 'stored', id: idOf(1), to: D1, kind: 'policy' });
    expect(s.put(d, ctx)).toMatchObject({ status: 'duplicate' });
    const same = doc({ sealed: 'b3RoZXI' });
    expect(s.put(same, ctx)).toMatchObject({ status: 'refused', reason: 'id-conflict' });
    expect(s.count()).toBe(1);
  });

  it('refuses an invalid document through the same check, without storing it', () => {
    const s = store();
    expect(s.put(doc({ key: other }), ctx)).toMatchObject({ status: 'refused', reason: 'bad-signature' });
    expect(s.count()).toBe(0);
  });

  it('keeps at most 32 per addressee: the oldest issuedAt goes out, the other addressee is untouched', () => {
    const s = store();
    for (let i = 0; i < CARRY_MAX_PER_ADDRESSEE; i++) s.put(doc({ id: idOf(i), issuedAt: NOW - 500 + i }), ctx);
    s.put(doc({ to: D2, id: idOf(900) }), ctx);
    const r = s.put(doc({ id: idOf(100), issuedAt: NOW - 1 }), ctx);
    expect(r).toMatchObject({ status: 'stored' });
    expect(s.count(D1)).toBe(CARRY_MAX_PER_ADDRESSEE);
    expect(s.has(idOf(0))).toBe(false);
    expect(s.has(idOf(1))).toBe(true);
    expect(s.count(D2)).toBe(1);
    expect(s.evictedIds()).toContain(idOf(0));
  });

  it('a new document older than the 32 it would displace is refused (quota), not stored', () => {
    const s = store();
    for (let i = 0; i < CARRY_MAX_PER_ADDRESSEE; i++) s.put(doc({ id: idOf(i), issuedAt: NOW - 500 + i }), ctx);
    expect(s.put(doc({ id: idOf(100), issuedAt: NOW - 900 }), ctx)).toMatchObject({ status: 'refused', reason: 'quota' });
    expect(s.count(D1)).toBe(CARRY_MAX_PER_ADDRESSEE);
  });

  it('an evicted id is remembered and refused again until it expires (no swap loop between carriers)', () => {
    const s = store();
    for (let i = 0; i < CARRY_MAX_PER_ADDRESSEE; i++) s.put(doc({ id: idOf(i), issuedAt: NOW - 500 + i }), ctx);
    s.put(doc({ id: idOf(100), issuedAt: NOW - 1 }), ctx);
    expect(s.put(doc({ id: idOf(0), issuedAt: NOW - 500 }), ctx)).toMatchObject({ status: 'refused', reason: 'evicted' });
  });

  it('keeps at most 256 documents in all; documents for unknown addressees are evicted first', () => {
    const s = store([D1, D2]);
    // 8 addressees x 32 = 256 documents: unknown addressees first.
    const unknown = Array.from({ length: 6 }, (_, i) => `aaaaaaa${i}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`);
    for (const to of unknown) for (let i = 0; i < 32; i++) s.put(doc({ to, id: idOf(Number(to[7]) * 100 + i), issuedAt: NOW - 100 + i }), ctx);
    for (let i = 0; i < 32; i++) s.put(doc({ to: D1, id: idOf(1000 + i), issuedAt: NOW - 100 + i }), ctx);
    for (let i = 0; i < 32; i++) s.put(doc({ to: D2, id: idOf(2000 + i), issuedAt: NOW - 100 + i }), ctx);
    expect(s.count()).toBe(CARRY_MAX_DOCUMENTS);
    // A known addressee's document arrives, full: an unknown addressee's oldest copy goes, the known ones stay.
    const r = s.put(doc({ to: D1, id: idOf(3000), issuedAt: NOW - 1 }), ctx);
    expect(r).toMatchObject({ status: 'stored' });
    expect(s.count()).toBe(CARRY_MAX_DOCUMENTS);
    expect(s.count(D2)).toBe(32);
    expect(s.has(idOf(3000))).toBe(true);
    expect(s.evictedIds().length).toBe(1);
  });

  it('keeps at most 4 MiB in all', () => {
    const s = store();
    const sealed = 'A'.repeat(60_000);
    let n = 0;
    for (const to of [D1, D2, D3, 'aaaaaaa1-aaaa-4aaa-8aaa-aaaaaaaaaaaa']) {
      for (let i = 0; i < 20; i++) s.put(doc({ to, id: idOf(n++), sealed, issuedAt: NOW - 100 + n }), ctx);
    }
    expect(s.bytes()).toBeLessThanOrEqual(CARRY_MAX_BYTES);
    expect(s.count()).toBeLessThan(80);
    expect(s.count()).toBeGreaterThan(60);
  });

  it('drops expired documents (sweep) and forgets the remembered ids when they expire', () => {
    let now = NOW;
    const s = new CarryStore({ isKnownAddressee: () => true, now: () => now });
    s.put(doc({ expiresAt: NOW + 100 }), ctx);
    s.put(doc({ id: idOf(2), expiresAt: NOW + 5000 }), ctx);
    now = NOW + 200;
    expect(s.sweep()).toEqual({ expired: 1 });
    expect(s.has(idOf(1))).toBe(false);
    expect(s.has(idOf(2))).toBe(true);
  });

  it('does not purge documents of an addressee that became known as revoked (a re-registration needs them, F5)', () => {
    const known = new Set([D1]);
    const s = new CarryStore({ isKnownAddressee: (u) => known.has(u), now: () => NOW });
    s.put(doc(), ctx);
    known.delete(D1);
    expect(s.sweep()).toEqual({ expired: 0 });
    expect(s.has(idOf(1))).toBe(true);
  });

  it('exposes what it holds only as envelopes (no payload accessor): list() returns the signed documents untouched', () => {
    const s = store();
    const d = doc();
    s.put(d, ctx);
    expect(s.list()).toEqual([d]);
  });
});
