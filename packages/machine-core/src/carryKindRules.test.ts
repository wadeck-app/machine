import { describe, expect, it } from 'vitest';
import type { Json } from './canonical.js';
import { CarryStore, type CarryEnvelopeCheck, type CarryStoreOptions } from './carry.js';
import { buildCarryAck } from './carryAck.js';
import { DOCUMENT_DOMAIN_V2, DOCUMENT_SKEW_SECONDS, documentId, type SignedDocument } from './document.js';
import { generateSigningKeyPair } from './keys.js';
import { signDocument } from './signed.js';

// carriers.md WP-5 (D-C12, D-C22): protected kinds are evicted last and a store full of them answers `quota`; the envelope check and the kind rules are injected.

const NOW = 1_800_000_000;
const D1 = '11111111-1111-4111-8111-111111111111';
const admin = generateSigningKeyPair();
const id1 = generateSigningKeyPair();
const ctx = { adminPublicKey: admin.publicKey, now: NOW };
const idOf = (n: number): string => documentId(`kinds:${n}`);

function doc(n: number, kind: string, issuedAt: number, to = D1): SignedDocument {
  const body = { v: 2, kind, to, id: idOf(n), issuedAt, expiresAt: NOW + 1000, payload: { sealed: 'c2VhbGVk' } };
  return { body, signature: signDocument(DOCUMENT_DOMAIN_V2, body as unknown as Json, admin.privateKeyPkcs8) } as unknown as SignedDocument;
}

const make = (extra: Partial<CarryStoreOptions> = {}): CarryStore => new CarryStore({ isKnownAddressee: () => true, now: () => NOW, ...extra });

describe('CarryStore protected kinds (D-C12)', () => {
  it('a full addressee keeps its revocation and policy-op and evicts the older policy first, even when the protected ones are older', () => {
    const s = make({ caps: { perAddressee: 3 } });
    s.put(doc(1, 'revocation', NOW - 900), ctx);
    s.put(doc(2, 'policy-op', NOW - 800), ctx);
    s.put(doc(3, 'policy', NOW - 700), ctx);
    expect(s.put(doc(4, 'policy', NOW - 600), ctx)).toMatchObject({ status: 'stored' });
    expect([s.has(idOf(1)), s.has(idOf(2)), s.has(idOf(3)), s.has(idOf(4))]).toEqual([true, true, false, true]);
    expect(s.evictedIds()).toEqual([idOf(3)]);
  });

  it('the global quota evicts unprotected documents before any protected one', () => {
    const s = make({ caps: { documents: 3 } });
    const other = '22222222-2222-4222-8222-222222222222';
    s.put(doc(1, 'revocation', NOW - 900, other), ctx);
    s.put(doc(2, 'policy', NOW - 800, other), ctx);
    s.put(doc(3, 'policy-op', NOW - 700), ctx);
    expect(s.put(doc(4, 'policy-op', NOW - 600), ctx)).toMatchObject({ status: 'stored' });
    expect([s.has(idOf(1)), s.has(idOf(2)), s.has(idOf(3)), s.has(idOf(4))]).toEqual([true, false, true, true]);
  });

  it('a store full of protected documents answers quota for a new protected one: nothing is evicted and the refusal is not remembered', () => {
    const s = make({ caps: { perAddressee: 2 } });
    s.put(doc(1, 'revocation', NOW - 900), ctx);
    s.put(doc(2, 'policy-op', NOW - 800), ctx);
    const r = s.put(doc(3, 'revocation', NOW - 100), ctx);
    expect(r).toMatchObject({ status: 'refused', reason: 'quota' });
    expect((r as { message: string }).message).toMatch(/protected|revocation|policy-op/);
    expect([s.has(idOf(1)), s.has(idOf(2)), s.has(idOf(3))]).toEqual([true, true, false]);
    expect(s.evictedIds()).toEqual([]);
    // Space appears (the addressee acked one): the refused document is taken at the next meeting, not refused as `evicted`.
    s.applyAck(buildCarryAck({ id: idOf(1), to: D1, outcome: 'installed', exp: NOW + 1000 }, id1.privateKeyPkcs8), (u) => (u === D1 ? id1.publicKey : undefined));
    expect(s.put(doc(3, 'revocation', NOW - 100), ctx)).toMatchObject({ status: 'stored' });
  });

  it('a store full of protected documents answers quota for an unprotected one too', () => {
    const s = make({ caps: { perAddressee: 2 } });
    s.put(doc(1, 'revocation', NOW - 900), ctx);
    s.put(doc(2, 'policy-op', NOW - 800), ctx);
    expect(s.put(doc(3, 'policy', NOW - 100), ctx)).toMatchObject({ status: 'refused', reason: 'quota' });
    expect(s.count()).toBe(2);
  });

  it('the protected kinds are injectable (a fake kind can be protected)', () => {
    const s = make({ caps: { perAddressee: 2 }, kindRules: { protected: ['policy'] } });
    s.put(doc(1, 'policy', NOW - 900), ctx);
    s.put(doc(2, 'peer', NOW - 800), ctx);
    s.put(doc(3, 'revocation', NOW - 700), ctx);
    expect([s.has(idOf(1)), s.has(idOf(2)), s.has(idOf(3))]).toEqual([true, false, true]);
  });
});

describe('CarryStore kind rules (D-C8)', () => {
  it('admin-key-copy is refused by default with the cause, and nothing is stored or remembered', () => {
    const s = make();
    const r = s.put(doc(1, 'admin-key-copy', NOW - 10), ctx);
    expect(r).toMatchObject({ status: 'refused', reason: 'not-carried' });
    expect((r as { message: string }).message).toMatch(/admin-key-copy/);
    expect(s.count()).toBe(0);
    expect(s.evictedIds()).toEqual([]);
  });
});

describe('CarryStore injected envelope check (D-C22)', () => {
  // A fake kind the document module does not know: the check is the caller's.
  const task = (n: number, over: { expiresAt?: number; to?: string } = {}) => ({ body: { kind: 'task', to: over.to ?? D1, id: idOf(n), issuedAt: NOW - 10, expiresAt: over.expiresAt ?? NOW + 1000 } }) as unknown as SignedDocument;
  const verifyEnvelope = (document: unknown, c: { now: number }): CarryEnvelopeCheck => {
    const b = (document as { body?: { kind?: string; to?: string; id?: string; issuedAt?: number; expiresAt?: number } }).body;
    if (b === undefined || b.kind !== 'task') {
      return { ok: false, reason: 'bad-shape', message: 'task: not a task envelope' };
    }
    if (c.now > (b.expiresAt as number) + DOCUMENT_SKEW_SECONDS) {
      return { ok: false, reason: 'expired', message: 'task: expired' };
    }
    return { ok: true, kind: b.kind, to: b.to as string, id: b.id as string, issuedAt: b.issuedAt as number, expiresAt: b.expiresAt as number, size: JSON.stringify(document).length };
  };
  const rules = { verifyEnvelope, kindRules: { protected: [], notCarried: [] } };

  it('holds, lists, acks and drops a document of a kind the document module does not know', () => {
    const s = make(rules);
    expect(s.put(task(1), ctx)).toMatchObject({ status: 'stored', kind: 'task' });
    expect(s.put(task(1), ctx)).toMatchObject({ status: 'duplicate' });
    expect(s.inventory().held).toEqual([idOf(1)]);
    const ack = buildCarryAck({ id: idOf(1), to: D1, outcome: 'installed', exp: NOW + 1000 }, id1.privateKeyPkcs8);
    expect(s.applyAck(ack, (u) => (u === D1 ? id1.publicKey : undefined))).toMatchObject({ status: 'dropped' });
    expect(s.has(idOf(1))).toBe(false);
    expect(s.put(task(1), ctx)).toMatchObject({ status: 'refused', reason: 'acked' });
  });

  it('expires it with the shared sweep rule', () => {
    let now = NOW;
    const s = make({ ...rules, now: () => now });
    s.put(task(2, { expiresAt: NOW + 100 }), ctx);
    now = NOW + 100 + DOCUMENT_SKEW_SECONDS + 1;
    expect(s.sweep()).toEqual({ expired: 1 });
    expect(s.count()).toBe(0);
  });

  it('refuses what the injected check refuses, with its reason', () => {
    const s = make(rules);
    expect(s.put(doc(3, 'policy', NOW - 10), ctx)).toMatchObject({ status: 'refused', reason: 'bad-shape' });
  });

  it('restore re-verifies with the injected check', () => {
    const a = make(rules);
    a.put(task(4), ctx);
    const b = make(rules);
    const report = b.restore(a.serialize(), ctx, () => undefined);
    expect(report).toMatchObject({ documents: 1, dropped: 0 });
    expect(b.has(idOf(4))).toBe(true);
  });
});
