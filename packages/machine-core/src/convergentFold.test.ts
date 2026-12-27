import { describe, expect, it } from 'vitest';
import {
  RETENTION_SECONDS, SKEW_SECONDS, WINDOW_MAX_SECONDS, admitDocument, advanceHorizon, canonicalState, checkAdmission, compareWrites, emptyFoldState, isAllowed, mergeStates,
  type FoldAdmitResult, type FoldBase, type FoldDoc, type FoldKind, type FoldState, type FoldWrite,
} from './convergentFold.js';

// MACH-236. The properties of convergentPolicyModel.test.ts (MACH-234, kept untouched) run against the PRODUCTION fold.
// The oracle below is independent of the fold: per key the greatest write of all documents, base = highest version.

const DAY = 86_400;
const R = RETENTION_SECONDS;
const NOW = 1_800_000_000;
const KEYS = ['a', 'b', 'c'];

const W = (key: string, kind: FoldKind, at: number, wid: string, payload?: FoldWrite['payload']): FoldWrite => ({ key, kind, at, wid, ...(payload ? { payload } : {}) });
const opDoc = (w: FoldWrite, windowDays = 3): FoldDoc => ({ id: w.wid, issuedAt: w.at, notAfter: w.at + windowDays * DAY, writes: [w] });
const policyDoc = (id: string, issuedAt: number, writes: FoldWrite[]): FoldDoc => ({ id, issuedAt, notAfter: issuedAt + 7 * DAY, writes });
const baseDoc = (id: string, version: number, keys: string[], issuedAt = NOW - 100): FoldDoc => ({ id, issuedAt, notAfter: issuedAt + DAY, writes: [], base: { version, keys } });

function admit(s: FoldState, d: FoldDoc, now = NOW): { state: FoldState; result: FoldAdmitResult } {
  return admitDocument(s, d, now);
}
function deliver(docs: FoldDoc[], order: number[], now = NOW): FoldState {
  let s = emptyFoldState();
  for (const i of order) s = admit(s, docs[i]!, now).state;
  return s;
}
const refusalOf = (r: FoldAdmitResult): string => (r.outcome === 'refused' ? r.refusal.reason : r.outcome);

// Own copy of the order on purpose: the oracle must not share code with the fold.
const oracleCmp = (a: FoldWrite, b: FoldWrite): number => {
  if (a.at !== b.at) {
    return a.at - b.at;
  }
  const ra = a.kind === 'remove' ? 1 : 0;
  const rb = b.kind === 'remove' ? 1 : 0;
  if (ra !== rb) {
    return ra - rb;
  }
  return a.wid < b.wid ? -1 : a.wid > b.wid ? 1 : 0;
};

function oracle(docs: FoldDoc[]): string {
  const best = new Map<string, FoldWrite>();
  let base: FoldBase = { version: 0, keys: [] };
  for (const d of docs) {
    if (d.base !== undefined && d.base.version > base.version) {
      base = d.base;
    }
    for (const w of d.writes) {
      const cur = best.get(w.key);
      if (cur === undefined || oracleCmp(w, cur) > 0) {
        best.set(w.key, w);
      }
    }
  }
  // Same shape as canonicalState, built by hand so a bug of the fold cannot hide in both.
  return JSON.stringify({ base, winners: [...best.entries()].sort(([x], [y]) => (x < y ? -1 : 1)) });
}

/** mulberry32. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** n documents, all valid at NOW: ops, whole policies copying earlier writes with their own `at`, legacy bases. Timestamps collide on purpose. */
function scenario(seed: number, n: number): FoldDoc[] {
  const r = rng(seed);
  const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
  const pool: FoldWrite[] = [];
  const docs: FoldDoc[] = [];
  for (let i = 0; i < n; i++) {
    const roll = r();
    if (roll < 0.12) {
      docs.push(baseDoc(`d${i}`, i + 1, KEYS.filter(() => r() < 0.5)));
    } else if (roll < 0.4 && pool.length > 0) {
      const issuedAt = NOW - Math.floor(r() * 3);
      const writes = pool.filter((w) => w.at <= issuedAt && r() < 0.6);
      const own = W(pick(KEYS), r() < 0.5 ? 'put' : 'remove', issuedAt, `d${i}`);
      pool.push(own);
      docs.push(policyDoc(`d${i}`, issuedAt, [...writes, own]));
    } else {
      const w = W(pick(KEYS), r() < 0.55 ? 'put' : 'remove', NOW - Math.floor(r() * 6), `d${i}`);
      pool.push(w);
      docs.push(opDoc(w));
    }
  }
  return docs;
}

function* permutations(n: number): Generator<number[]> {
  const a = Array.from({ length: n }, (_, i) => i);
  function* rec(k: number): Generator<number[]> {
    if (k === n) {
      yield [...a];
      return;
    }
    for (let i = k; i < n; i++) {
      [a[k], a[i]] = [a[i]!, a[k]!];
      yield* rec(k + 1);
      [a[k], a[i]] = [a[i]!, a[k]!];
    }
  }
  yield* rec(0);
}

function orderWithDuplicates(r: () => number, n: number, extra: number): number[] {
  const order = Array.from({ length: n }, (_, i) => i).sort(() => r() - 0.5);
  for (let k = 0; k < extra; k++) order.splice(Math.floor(r() * (order.length + 1)), 0, Math.floor(r() * n));
  return order;
}

/** NEGATIVE CONTROL: arrival order, last document delivered wins. Independent of the fold. */
function naiveCanon(docs: FoldDoc[], order: number[]): string {
  const m = new Map<string, FoldWrite>();
  for (const i of order) for (const w of docs[i]!.writes) m.set(w.key, w);
  return JSON.stringify([...m.entries()].sort(([x], [y]) => (x < y ? -1 : 1)));
}

describe('convergence: any order, any duplicate, one final state (production fold)', () => {
  it('every permutation of 3..6 documents ends in the state the spec sentence defines', () => {
    let bad: string | undefined;
    let runs = 0;
    for (let seed = 1; seed <= 25 && bad === undefined; seed++) {
      const n = 3 + (seed % 4);
      const docs = scenario(seed, n);
      const want = oracle(docs);
      for (const order of permutations(n)) {
        runs++;
        const got = canonicalState(deliver(docs, order));
        if (got !== want) {
          bad = `seed ${seed} order ${order.join(',')}\n got  ${got}\n want ${want}`;
          break;
        }
      }
    }
    expect(bad).toBeUndefined();
    expect(runs).toBeGreaterThan(2_000);
  });

  it('seeded sampling of 7..11 documents, with duplicates, ends in one state', () => {
    let bad: string | undefined;
    for (let seed = 200; seed < 230 && bad === undefined; seed++) {
      const r = rng(seed);
      const n = 7 + (seed % 5);
      const docs = scenario(seed, n);
      const want = oracle(docs);
      for (let k = 0; k < 40; k++) {
        const order = orderWithDuplicates(r, n, 1 + Math.floor(r() * 6));
        if (canonicalState(deliver(docs, order)) !== want) {
          bad = `seed ${seed} order ${order.join(',')}`;
          break;
        }
      }
    }
    expect(bad).toBeUndefined();
  });

  it('a duplicate changes nothing and is reported as such', () => {
    const d = opDoc(W('a', 'put', NOW - 5, 'o1'));
    const first = admit(emptyFoldState(), d);
    expect(first.result.outcome).toBe('admitted');
    const again = admit(first.state, d);
    expect(again.result.outcome).toBe('duplicate');
    expect(canonicalState(again.state)).toBe(canonicalState(first.state));
    expect(again.state.gen).toBe(first.state.gen);
  });

  it('the same id with other content is refused id-conflict, with a cause and a fix, and changes nothing', () => {
    const first = admit(emptyFoldState(), opDoc(W('a', 'put', NOW - 5, 'o1')));
    const other = admit(first.state, { ...opDoc(W('a', 'remove', NOW - 4, 'o1')), id: 'o1' });
    expect(refusalOf(other.result)).toBe('id-conflict');
    if (other.result.outcome === 'refused') {
      expect(other.result.refusal.cause.length).toBeGreaterThan(10);
      expect(other.result.refusal.fix.length).toBeGreaterThan(10);
    }
    expect(canonicalState(other.state)).toBe(canonicalState(first.state));
  });

  it('NEGATIVE CONTROL: arrival order does NOT converge, so the property above can fail', () => {
    const put = opDoc(W('a', 'put', NOW - 20, 'o1'));
    const rem = opDoc(W('a', 'remove', NOW - 10, 'o2'));
    expect(new Set([naiveCanon([put, rem], [0, 1]), naiveCanon([put, rem], [1, 0])]).size).toBe(2);
    expect(new Set([deliver([put, rem], [0, 1]), deliver([put, rem], [1, 0])].map((s) => canonicalState(s))).size).toBe(1);
    let diverging = 0;
    for (let seed = 1; seed <= 25; seed++) {
      const docs = scenario(seed, 4);
      const finals = new Set<string>();
      for (const order of permutations(4)) finals.add(naiveCanon(docs, order));
      if (finals.size > 1) {
        diverging++;
      }
    }
    expect(diverging).toBeGreaterThan(5);
  });
});

describe('merge of two states: commutative, associative, idempotent', () => {
  it('holds over generated scenarios split in three parts', () => {
    let bad: string | undefined;
    for (let seed = 300; seed < 340 && bad === undefined; seed++) {
      const docs = scenario(seed, 9);
      const part = (from: number, to: number): FoldState => deliver(docs, Array.from({ length: to - from }, (_, i) => from + i));
      const [x, y, z] = [part(0, 3), part(3, 6), part(6, 9)];
      const c = (s: FoldState): string => canonicalState(s);
      const whole = c(deliver(docs, [...docs.keys()]));
      if (c(mergeStates(x!, y!)) !== c(mergeStates(y!, x!))) {
        bad = `commutative ${seed}`;
      } else if (c(mergeStates(x!, x!)) !== c(x!)) {
        bad = `idempotent ${seed}`;
      } else if (c(mergeStates(mergeStates(x!, y!), z!)) !== c(mergeStates(x!, mergeStates(y!, z!)))) {
        bad = `associative ${seed}`;
      } else if (c(mergeStates(mergeStates(x!, y!), z!)) !== whole) {
        bad = `merge differs from delivering everything ${seed}`;
      }
    }
    expect(bad).toBeUndefined();
  });
});

describe('named cases', () => {
  it('sleeping target: an unread older remove still beats the copied allow; a newer deliberate put beats the remove', () => {
    const r1 = opDoc(W('a', 'remove', NOW - 300, 'r1'));
    const stale = policyDoc('P1', NOW - 100, [W('a', 'put', NOW - 500, 'old-a'), W('b', 'put', NOW - 100, 'P1')]);
    for (const order of permutations(2)) {
      const s = deliver([r1, stale], order);
      expect(isAllowed(s, 'a', NOW)).toBe(false);
      expect(isAllowed(s, 'b', NOW)).toBe(true);
    }
    const readd = policyDoc('P2', NOW - 100, [W('a', 'put', NOW - 100, 'P2')]);
    for (const order of permutations(2)) expect(isAllowed(deliver([r1, readd], order), 'a', NOW)).toBe(true);
  });

  it('REJECTED variant S1 (stamp every entry at issuedAt, remove what is omitted) resurrects an unread remove: the fold alone cannot prevent it, explicit copied writes (S2) do', () => {
    const s1 = (id: string, issuedAt: number, keep: string[]): FoldDoc => policyDoc(id, issuedAt, KEYS.map((k) => W(k, keep.includes(k) ? 'put' : 'remove', issuedAt, id)));
    const unreadRemove = opDoc(W('a', 'remove', NOW - 300, 'r1'));
    const unreadAllow = opDoc(W('b', 'put', NOW - 200, 'o2'));
    const s = deliver([unreadRemove, unreadAllow, s1('P', NOW - 100, ['a'])], [0, 1, 2]);
    expect(isAllowed(s, 'a', NOW)).toBe(true);
    expect(isAllowed(s, 'b', NOW)).toBe(false);
    const s2 = deliver([unreadRemove, unreadAllow, policyDoc('P', NOW - 100, [W('a', 'put', NOW - 500, 'old-a')])], [0, 1, 2]);
    expect(isAllowed(s2, 'a', NOW)).toBe(false);
    expect(isAllowed(s2, 'b', NOW)).toBe(true);
  });

  it('remove then re-add, any order: the later write wins; a re-add stamped before the remove stays removed', () => {
    const docs = [opDoc(W('a', 'put', NOW - 300, 'p1')), opDoc(W('a', 'remove', NOW - 200, 'r1')), opDoc(W('a', 'put', NOW - 100, 'p2'))];
    for (const order of permutations(3)) expect(isAllowed(deliver(docs, order), 'a', NOW), order.join()).toBe(true);
    const behind = [opDoc(W('a', 'remove', NOW - 200, 'r1')), opDoc(W('a', 'put', NOW - 250, 'p3'))];
    for (const order of permutations(2)) expect(isAllowed(deliver(behind, order), 'a', NOW)).toBe(false);
  });

  it('order of two writes: at, then restriction first, then wid', () => {
    expect(compareWrites(W('a', 'put', 5, 'x'), W('a', 'remove', 4, 'x'))).toBeGreaterThan(0);
    expect(compareWrites(W('a', 'remove', 5, 'a'), W('a', 'put', 5, 'z'))).toBeGreaterThan(0);
    expect(compareWrites(W('a', 'put', 5, 'b'), W('a', 'put', 5, 'a'))).toBeGreaterThan(0);
    expect(compareWrites(W('a', 'put', 5, 'a'), W('a', 'put', 5, 'a'))).toBe(0);
    const x = opDoc(W('a', 'put', NOW - 10, 'o1', { limit: 5 }));
    const y = opDoc(W('a', 'put', NOW - 10, 'o2', { limit: 9 }));
    for (const order of permutations(2)) expect(deliver([x, y], order).winners.get('a')?.payload?.limit).toBe(9);
    const put = opDoc(W('a', 'put', NOW - 10, 'zz'));
    const rem = opDoc(W('a', 'remove', NOW - 10, 'aa'));
    for (const order of permutations(2)) expect(isAllowed(deliver([put, rem], order), 'a', NOW)).toBe(false);
  });

  it('wrong clock: up to SKEW ahead wins and the loser is told which write beat it; beyond SKEW it is refused clock-ahead and nothing is stored', () => {
    const fast = opDoc(W('a', 'put', NOW + 90, 'A1'));
    const later = opDoc(W('a', 'remove', NOW - 5, 'B1'));
    for (const order of permutations(2)) expect(isAllowed(deliver([fast, later], order), 'a', NOW)).toBe(true);
    const one = admit(emptyFoldState(), fast);
    const two = admit(one.state, later);
    expect(two.result).toMatchObject({ outcome: 'admitted' });
    if (two.result.outcome === 'admitted') {
      expect(two.result.shadowed).toHaveLength(1);
      expect(two.result.shadowed[0]).toMatchObject({ key: 'a', direction: 'lost-to', write: { wid: 'B1' }, against: { wid: 'A1' } });
    }
    const bomb = admit(emptyFoldState(), opDoc(W('a', 'put', NOW + SKEW_SECONDS + 1, 'A2')));
    expect(refusalOf(bomb.result)).toBe('clock-ahead');
    expect(bomb.state.winners.size).toBe(0);
    // A write inside a whole policy dated ahead is refused too, even when the document itself is not.
    const sneaky = admit(emptyFoldState(), policyDoc('P', NOW, [W('a', 'put', NOW + SKEW_SECONDS + 1, 'x')]));
    expect(refusalOf(sneaky.result)).toBe('clock-ahead');
    // Exactly at the bound is accepted.
    expect(refusalOf(admit(emptyFoldState(), opDoc(W('a', 'put', NOW + SKEW_SECONDS, 'ok'))).result)).toBe('admitted');
  });

  it('a write that beats the current winner reports what it overrode', () => {
    const one = admit(emptyFoldState(), opDoc(W('a', 'put', NOW - 50, 'p1')));
    const two = admit(one.state, opDoc(W('a', 'remove', NOW - 10, 'r1')));
    if (two.result.outcome !== 'admitted') {
      throw new Error('expected admitted');
    }
    expect(two.result.shadowed).toEqual([{ key: 'a', direction: 'overrode', write: W('a', 'remove', NOW - 10, 'r1'), against: W('a', 'put', NOW - 50, 'p1') }]);
    // The same write copied by a later whole policy is not shadowed by itself.
    const three = admit(two.state, policyDoc('P', NOW - 5, [W('a', 'remove', NOW - 10, 'r1')]));
    if (three.result.outcome !== 'admitted') {
      throw new Error('expected admitted');
    }
    expect(three.result.shadowed).toEqual([]);
  });

  it('admission checks as pure functions: expired, window-too-long, clock-ahead, each with cause and fix', () => {
    const put = opDoc(W('a', 'put', NOW - 5 * DAY, 'p1'), 30);
    expect(checkAdmission(put, NOW)).toBeUndefined();
    const expired = checkAdmission({ ...put, notAfter: NOW - DAY }, NOW);
    expect(expired?.reason).toBe('expired');
    const long = checkAdmission({ ...put, id: 'w', notAfter: put.issuedAt + WINDOW_MAX_SECONDS + 1 }, NOW);
    expect(long?.reason).toBe('window-too-long');
    const ahead = checkAdmission(opDoc(W('a', 'put', NOW + SKEW_SECONDS + 1, 'f')), NOW);
    expect(ahead?.reason).toBe('clock-ahead');
    for (const r of [expired, long, ahead]) {
      expect(r?.cause.length).toBeGreaterThan(10);
      expect(r?.fix.length).toBeGreaterThan(10);
    }
    expect(refusalOf(admit(emptyFoldState(), { ...opDoc(W('a', 'remove', NOW - 4 * DAY, 'r1')), notAfter: NOW - DAY }).result)).toBe('expired');
  });

  it('expired window: late arrival changes nothing; the state then differs from the complete set (liveness, not convergence)', () => {
    const rem = { ...opDoc(W('a', 'remove', NOW - 4 * DAY, 'r1')), notAfter: NOW - DAY };
    const put = opDoc(W('a', 'put', NOW - 5 * DAY, 'p1'), 30);
    for (const order of permutations(2)) expect(isAllowed(deliver([put, rem], order), 'a', NOW)).toBe(true);
    expect(canonicalState(deliver([put, rem], [1, 0]))).not.toBe(oracle([put, rem]));
  });

  it('refused documents never move the horizon or the generation', () => {
    const s = admit(emptyFoldState(), opDoc(W('a', 'put', NOW - 5, 'p1'))).state;
    const later = NOW + 10 * R;
    const out = admit(s, opDoc(W('a', 'put', later + SKEW_SECONDS + 1, 'bomb')), later);
    expect(refusalOf(out.result)).toBe('clock-ahead');
    expect(out.state).toBe(s);
  });

  it('replay: an older document re-sent later cannot undo a newer write, nor widen after the remove was forgotten (older-than-horizon is reported)', () => {
    const put = opDoc(W('a', 'put', NOW - 100, 'p1'), 30);
    const rem = opDoc(W('a', 'remove', NOW - 50, 'r1'));
    let s = deliver([put, rem], [1, 0, 0, 1]);
    expect(isAllowed(s, 'a', NOW)).toBe(false);
    const later = NOW + R + 10;
    s = advanceHorizon(s, later);
    expect(s.winners.size).toBe(0);
    expect(isAllowed(s, 'a', later)).toBe(false);
    const res = admit(s, policyDoc('P', later - 10, [W('a', 'put', NOW - 100, 'p1')]), later);
    expect(res.result).toMatchObject({ outcome: 'admitted', ignored: ['a'] });
    expect(isAllowed(res.state, 'a', later)).toBe(false);
  });

  it('tombstone memory is bounded by the retention, except while the legacy base still holds the key', () => {
    const rem = opDoc(W('a', 'remove', NOW - 10, 'r1'));
    let s = deliver([rem], [0]);
    expect(s.winners.size).toBe(1);
    expect(advanceHorizon(s, NOW - 10 + R - 1).winners.size).toBe(1);
    s = advanceHorizon(s, NOW - 10 + R + 1);
    expect(s.winners.size).toBe(0);
    let t = deliver([baseDoc('B1', 5, ['a']), rem], [1, 0]);
    expect(isAllowed(t, 'a', NOW)).toBe(false);
    t = advanceHorizon(t, NOW + 10 * R);
    expect(t.winners.size).toBe(1);
    expect(isAllowed(t, 'a', NOW + 10 * R)).toBe(false);
    t = admit(t, baseDoc('B2', 6, [], NOW + 10 * R - 10), NOW + 10 * R).state;
    expect(t.winners.size).toBe(0);
  });

  it('the horizon never moves backwards', () => {
    const s = advanceHorizon(emptyFoldState(), NOW);
    expect(advanceHorizon(s, NOW - 10 * R).floor).toBe(s.floor);
  });

  it('restriction ops stay compatible: a remove beats the legacy base layer whatever the order; a v7 put beats the remove', () => {
    const base5 = baseDoc('B5', 5, ['a', 'b']);
    const base6 = baseDoc('B6', 6, ['a'], NOW - 90);
    const rem = opDoc(W('a', 'remove', NOW - 50, 'r1'));
    for (const order of permutations(3)) {
      const s = deliver([base5, base6, rem], order);
      expect(isAllowed(s, 'a', NOW), order.join()).toBe(false);
      expect(isAllowed(s, 'b', NOW), order.join()).toBe(false);
    }
    const readd = opDoc(W('a', 'put', NOW - 10, 'p2'));
    for (const order of permutations(4)) expect(isAllowed(deliver([base5, base6, rem, readd], order), 'a', NOW), order.join()).toBe(true);
    // A base key with no write is allowed.
    expect(isAllowed(deliver([base6], [0]), 'a', NOW)).toBe(true);
  });

  it('limits and expiry: a renewal is a newer put; an expired winner is not allowed and does not revive an older write', () => {
    const first = opDoc(W('a', 'put', NOW - 300, 'p1', { expires: NOW + 10, limit: 3 }), 30);
    const renew = opDoc(W('a', 'put', NOW - 100, 'p2', { expires: NOW + 1000, limit: 3 }), 30);
    const rem = opDoc(W('a', 'remove', NOW - 200, 'r1'));
    for (const order of permutations(3)) {
      const s = deliver([first, renew, rem], order);
      expect(isAllowed(s, 'a', NOW), order.join()).toBe(true);
      expect(isAllowed(s, 'a', NOW + 1001)).toBe(false);
    }
    const lone = deliver([first], [0]);
    expect(isAllowed(lone, 'a', NOW + 11)).toBe(false);
    expect(lone.winners.get('a')?.kind).toBe('put');
  });

  it('two admin machines with skew: both converge; the write dated later wins even if made earlier in real time', () => {
    const a = opDoc(W('a', 'remove', NOW - 130, 'A1'));
    const b = opDoc(W('a', 'put', NOW - 90, 'B1'));
    for (const order of permutations(2)) expect(isAllowed(deliver([a, b], order), 'a', NOW)).toBe(true);
  });

  it('rolled-back store: the generation shows it; replaying every document restores the exact state; a deleted remove cannot be recovered', () => {
    const put = opDoc(W('a', 'put', NOW - 300, 'p1'), 30);
    const rem = opDoc(W('a', 'remove', NOW - 200, 'r1'));
    const whole = deliver([put, rem], [0, 1]);
    const restored = deliver([put], [0]);
    expect(restored.gen < whole.gen).toBe(true);
    for (const order of [[0, 1], [1, 0], [1, 0, 1]]) {
      let again = restored;
      for (const i of order) again = admit(again, [put, rem][i]!).state;
      expect(canonicalState(again)).toBe(canonicalState(whole));
    }
    expect(isAllowed(restored, 'a', NOW)).toBe(true);
  });

  it('a document that was never delivered cannot be reached by reordering the others', () => {
    const docs = [opDoc(W('a', 'put', NOW - 20, 'p1')), opDoc(W('b', 'remove', NOW - 10, 'r1'))];
    expect(canonicalState(deliver(docs, [0]))).not.toBe(oracle(docs));
    expect(canonicalState(deliver(docs, [0]))).toBe(oracle([docs[0]!]));
  });

  it('the fold is pure: the input state is never mutated', () => {
    const s0 = emptyFoldState();
    const before = canonicalState(s0);
    const s1 = admit(s0, opDoc(W('a', 'put', NOW - 5, 'p1'))).state;
    const snap = canonicalState(s1);
    admit(s1, opDoc(W('a', 'remove', NOW - 1, 'r1')));
    advanceHorizon(s1, NOW + 10 * R);
    expect(canonicalState(s0)).toBe(before);
    expect(canonicalState(s1)).toBe(snap);
  });
});
