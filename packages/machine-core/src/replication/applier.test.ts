import { describe, expect, it } from 'vitest';
import { Applier } from './applier.js';
import { makeDoc, uuidOf } from './timelines.js';

// The addressee decides what it received (peer-fallback.md, "Model"). These tests pin the order-independence rules the replication layer relies on.

const T = uuidOf('T');
const D = uuidOf('D');
const NOW = 1_000_000;

const peer = (subject: string, serial: number, salt = 'p') => makeDoc({ kind: 'peer', to: T, issuedAt: NOW, inner: { subject, serial }, salt });
const revoke = (entries: { uuid: string; serial: number }[], salt = 'r', issuedAt = NOW) => makeDoc({ kind: 'revocation', to: T, issuedAt, inner: { entries }, salt });
const aliases = (serial: number, content: string) => makeDoc({ kind: 'aliases', to: T, issuedAt: NOW, inner: { serial, content }, salt: content });
const policy = (version: number, baseVersion: number, content = 'c') => makeDoc({ kind: 'policy', to: T, issuedAt: NOW, inner: { version, baseVersion, content }, salt: `${version}${content}` });

const fresh = (o: Partial<ConstructorParameters<typeof Applier>[0]> = {}) => new Applier({ self: T, ...o });

describe('Applier: idempotence and expiry', () => {
  it('installs a peer document once, the second arrival is already-installed', () => {
    const a = fresh();
    const doc = peer(D, 1);
    expect(a.apply(doc, NOW)).toBe('installed');
    expect(a.apply(doc, NOW)).toBe('already-installed');
    expect(a.state().peers).toEqual({ [D]: 1 });
  });

  it('refuses an expired document without remembering it as handled', () => {
    const a = fresh({ skew: 30 });
    const doc = peer(D, 1);
    expect(a.apply(doc, doc.expiresAt + 31)).toBe('expired');
    expect(a.handled.has(doc.id)).toBe(false);
    expect(a.apply(doc, doc.expiresAt + 30)).toBe('installed');
  });

  it('refuses a document addressed to somebody else, loudly', () => {
    const a = fresh();
    expect(() => a.apply(makeDoc({ kind: 'peer', to: D, issuedAt: NOW, inner: { subject: uuidOf('Z'), serial: 1 } }), NOW)).toThrow(/addressed to/);
  });
});

describe('Applier: revocation wins in any order (P6)', () => {
  it('peer then revocation, revocation then peer: same state, D is not trusted', () => {
    const p = peer(D, 1);
    const r = revoke([{ uuid: D, serial: 1 }]);
    const one = fresh();
    one.apply(p, NOW);
    one.apply(r, NOW);
    const two = fresh();
    two.apply(r, NOW);
    expect(two.apply(p, NOW)).toBe('rejected');
    expect(one.state()).toEqual(two.state());
    expect(one.state().peers).toEqual({});
    expect(one.state().revoked).toEqual({ [D]: 1 });
  });

  it('a registration with a higher serial survives a revocation of the lower one', () => {
    const a = fresh();
    a.apply(revoke([{ uuid: D, serial: 1 }]), NOW);
    expect(a.apply(peer(D, 2), NOW)).toBe('installed');
    expect(a.state().peers).toEqual({ [D]: 2 });
  });

  it('revocations merge grow-only whatever their issuedAt: the older list still adds its entry', () => {
    const E = uuidOf('E');
    const a = fresh();
    a.apply(revoke([{ uuid: D, serial: 1 }], 'new', NOW + 100), NOW + 100);
    a.apply(revoke([{ uuid: E, serial: 1 }], 'old', NOW), NOW + 100);
    expect(a.state().revoked).toEqual({ [D]: 1, [E]: 1 });
  });

  it('a revocation merged from a peer catch-up (no document) removes the trust too', () => {
    const a = fresh();
    a.apply(peer(D, 1), NOW);
    expect(a.mergeRevocations([{ uuid: D, serial: 1 }])).toBe(true);
    expect(a.mergeRevocations([{ uuid: D, serial: 1 }])).toBe(false);
    expect(a.trusts(D)).toBe(false);
  });
});

describe('Applier: aliases and equal serials (partition conflict)', () => {
  it('a lower serial is superseded, a higher one replaces', () => {
    const a = fresh();
    expect(a.apply(aliases(5, 'x'), NOW)).toBe('installed');
    expect(a.apply(aliases(4, 'y'), NOW)).toBe('superseded');
    expect(a.apply(aliases(6, 'z'), NOW)).toBe('installed');
    expect(a.state().aliases?.serial).toBe(6);
  });

  it('equal serial, different content: reported as a conflict in both orders', () => {
    const x = aliases(5, 'x');
    const y = aliases(5, 'y');
    for (const order of [[x, y], [y, x]]) {
      const a = fresh({ aliasTie: 'rank' });
      for (const d of order) a.apply(d, NOW);
      expect(a.conflicts).toHaveLength(1);
      expect(a.conflicts[0]).toMatchObject({ kind: 'aliases', ids: [x.id, y.id].sort() });
    }
  });

  it('tie rule "rank" (serial, then id) gives the same final state in both orders, "first" (today) does not', () => {
    const x = aliases(5, 'x');
    const y = aliases(5, 'y');
    const finalId = (tie: 'first' | 'rank', order: typeof x[]) => {
      const a = fresh({ aliasTie: tie });
      for (const d of order) a.apply(d, NOW);
      return a.state().aliases?.id;
    };
    expect(finalId('rank', [x, y])).toBe(finalId('rank', [y, x]));
    expect(finalId('first', [x, y])).not.toBe(finalId('first', [y, x]));
  });
});

describe('Applier: policy compare-and-set chain', () => {
  const p1 = policy(1, 0);
  const p2 = policy(2, 1);
  const p3 = policy(3, 2);

  it('a policy whose base is not installed yet stays pending and installs when its base arrives', () => {
    const a = fresh();
    expect(a.apply(p3, NOW)).toBe('pending');
    expect(a.apply(p2, NOW)).toBe('pending');
    expect(a.apply(p1, NOW)).toBe('installed');
    const resolved = a.retryPending(NOW);
    expect(resolved.map((r) => [r.doc.id, r.outcome])).toEqual([[p2.id, 'installed'], [p3.id, 'installed']]);
    expect(a.state().policy).toEqual({ version: 3, highestSeen: 3, id: p3.id });
  });

  it('every one of the 6 arrival orders of a 3-policy chain ends at version 3', () => {
    const orders = [[p1, p2, p3], [p1, p3, p2], [p2, p1, p3], [p2, p3, p1], [p3, p1, p2], [p3, p2, p1]];
    for (const order of orders) {
      const a = fresh();
      for (const d of order) {
        a.apply(d, NOW);
        a.retryPending(NOW);
      }
      expect(a.state().policy?.version).toBe(3);
    }
  });

  it('an old version replayed after a newer one is superseded (rollback refusal), not installed', () => {
    const a = fresh();
    for (const d of [p1, p2]) {
      a.apply(d, NOW);
      a.retryPending(NOW);
    }
    const replay = policy(1, 0, 'other');
    expect(a.apply(replay, NOW)).toBe('superseded');
    expect(a.state().policy?.version).toBe(2);
  });

  it('two policies with the same base and version: first wins and the conflict is reported; rank-replace picks the same winner in both orders', () => {
    const x = policy(2, 1, 'x');
    const y = policy(2, 1, 'y');
    const first = (order: typeof x[]) => {
      const a = fresh();
      a.apply(p1, NOW);
      for (const d of order) a.apply(d, NOW);
      return a;
    };
    const a1 = first([x, y]);
    const a2 = first([y, x]);
    expect(a1.state().policy?.id).toBe(x.id);
    expect(a2.state().policy?.id).toBe(y.id);
    expect(a1.conflicts[0]).toMatchObject({ kind: 'policy', ids: [x.id, y.id].sort() });
    expect(a2.conflicts).toHaveLength(1);
    const ranked = (order: typeof x[]) => {
      const a = fresh({ policyConflict: 'rank-replace' });
      a.apply(p1, NOW);
      for (const d of order) a.apply(d, NOW);
      return a.state().policy?.id;
    };
    expect(ranked([x, y])).toBe(ranked([y, x]));
  });
});
