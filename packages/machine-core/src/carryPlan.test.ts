import { describe, expect, it } from 'vitest';
import { CARRY_MAX_CARRIERS, chooseCarriers, type CarryCandidate, type CarryDocInput } from './carryPlan.js';
import { documentId } from './document.js';

const uuid = (n: number): string => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
const ORIGIN = uuid(1);
const ADDRESSEE = uuid(2);
const idOf = (n: number): string => documentId(`plan:${n}`);

const docFor = (to: string, over: Partial<CarryDocInput> = {}): CarryDocInput => ({ id: idOf(1), to, kind: 'peer', outcome: 'unreachable', ...over });
const answered = (n: number, answer: CarryCandidate['answer'] = 'handshake'): CarryCandidate => ({ uuid: uuid(n), answer });
const choose = (documents: CarryDocInput[], candidates: CarryCandidate[], over: { revoked?: string[]; untrusted?: string[] } = {}) =>
  chooseCarriers({
    origin: ORIGIN,
    documents,
    candidates,
    isTrusted: (u) => !(over.untrusted ?? []).includes(u),
    isRevoked: (u) => (over.revoked ?? []).includes(u),
  });

describe('carrier choice at signing time', () => {
  it('the addressee is never its own carrier, and the origin is never listed as a peer carrier', () => {
    const r = choose([docFor(ADDRESSEE)], [answered(2, 'delivery'), answered(3, 'delivery'), answered(1, 'delivery')]);
    expect(r.carried).toHaveLength(1);
    expect(r.carried[0]!.peers).toEqual([uuid(3)]);
    expect(r.carried[0]!.origin).toBe(ORIGIN);
  });

  it('a revoked machine is never chosen, nor a machine that is not trusted, nor one that did not answer', () => {
    const r = choose([docFor(ADDRESSEE)], [answered(3), answered(4), answered(5), { uuid: uuid(6), answer: 'none' }], { revoked: [uuid(3)], untrusted: [uuid(4)] });
    expect(r.carried[0]!.peers).toEqual([uuid(5)]);
  });

  it('at most 8 peer carriers, those that took a document just now first, then by uuid (deterministic), whatever the input order', () => {
    expect(CARRY_MAX_CARRIERS).toBe(8);
    const candidates = [...Array.from({ length: 12 }, (_, i) => answered(10 + i)), answered(40, 'delivery'), answered(41, 'delivery')];
    const r = choose([docFor(ADDRESSEE)], candidates);
    const peers = r.carried[0]!.peers;
    expect(peers).toHaveLength(8);
    expect(peers.slice(0, 2)).toEqual([uuid(40), uuid(41)]);
    expect(peers.slice(2)).toEqual([10, 11, 12, 13, 14, 15].map(uuid));
    const shuffled = choose([docFor(ADDRESSEE)], [...candidates].reverse());
    expect(shuffled.carried[0]!.peers).toEqual(peers);
  });

  it('a duplicate candidate counts once and keeps its best answer', () => {
    const r = choose([docFor(ADDRESSEE)], [answered(3, 'handshake'), answered(3, 'delivery'), answered(4, 'handshake')]);
    expect(r.carried[0]!.peers).toEqual([uuid(3), uuid(4)]);
  });

  it('admin-key-copy is filtered (decision D-C8)', () => {
    const r = choose([docFor(ADDRESSEE, { kind: 'admin-key-copy' })], [answered(3)]);
    expect(r.carried).toEqual([]);
    expect(r.skipped).toEqual([expect.objectContaining({ id: idOf(1), reason: 'not-carried-kind' })]);
    expect(r.skipped[0]!.message).toMatch(/admin-key-copy/);
  });

  it('a content refusal is not carried, and the report names the outcome', () => {
    for (const outcome of ['bad-signature', 'wrong-mode', 'install-refused', 'something-new']) {
      const r = choose([docFor(ADDRESSEE, { outcome })], [answered(3)]);
      expect(r.carried, outcome).toEqual([]);
      expect(r.skipped[0]).toMatchObject({ reason: 'refused', outcome });
      expect(r.skipped[0]!.message).toContain(outcome);
    }
  });

  it('a document the addressee already took is not carried', () => {
    for (const outcome of ['installed', 'already-installed']) {
      const r = choose([docFor(ADDRESSEE, { outcome })], [answered(3)]);
      expect(r.carried, outcome).toEqual([]);
      expect(r.skipped[0]).toMatchObject({ reason: 'delivered', outcome });
    }
  });

  it('an unreachable addressee is carried, so are no-answer, peer-too-old and deferred', () => {
    for (const outcome of ['unreachable', 'no-answer', 'peer-too-old', 'deferred']) {
      const r = choose([docFor(ADDRESSEE, { outcome })], [answered(3)]);
      expect(r.carried, outcome).toHaveLength(1);
      expect(r.skipped).toEqual([]);
    }
  });

  it('zero carriers is reported as zero: no peer, the origin still holds its own copy', () => {
    const r = choose([docFor(ADDRESSEE)], []);
    expect(r.carried[0]).toMatchObject({ peers: [], origin: ORIGIN, holders: 1, noPeer: true });
    expect(r.carried[0]!.message).toMatch(/no other machine answered/);
    const r2 = choose([docFor(ADDRESSEE)], [answered(3)]);
    expect(r2.carried[0]).toMatchObject({ holders: 2, noPeer: false });
    expect(r2.carried[0]!.message).toBe('');
  });

  it('every document gets its own carriers: the addressee of one is a carrier of another', () => {
    const r = choose([docFor(ADDRESSEE), docFor(uuid(3), { id: idOf(2) })], [answered(2, 'delivery'), answered(3, 'delivery')]);
    expect(r.carried.map((c) => c.peers)).toEqual([[uuid(3)], [uuid(2)]]);
  });

  it('a revoked addressee gets no document (nothing is carried for it)', () => {
    const r = choose([docFor(ADDRESSEE)], [answered(3)], { revoked: [ADDRESSEE] });
    expect(r.carried).toEqual([]);
    expect(r.skipped[0]).toMatchObject({ reason: 'revoked-addressee' });
    expect(r.skipped[0]!.message).toContain(ADDRESSEE);
  });

  it('fails loudly on an input that is a caller bug', () => {
    expect(() => choose([docFor('not-a-uuid')], [])).toThrow(/addressee/);
    expect(() => chooseCarriers({ origin: 'x', documents: [], candidates: [], isTrusted: () => true, isRevoked: () => false })).toThrow(/origin/);
    expect(() => choose([docFor(ADDRESSEE), docFor(ADDRESSEE)], [])).toThrow(/twice/);
    expect(() => choose([], [{ uuid: 'nope', answer: 'handshake' }])).toThrow(/candidate/);
    expect(() => choose([], [{ uuid: uuid(3), answer: 'maybe' as never }])).toThrow(/answer/);
  });
});
