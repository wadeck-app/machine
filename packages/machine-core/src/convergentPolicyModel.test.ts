import { describe, expect, it } from 'vitest';

// MACH-234. Property tests of the CONVERGENT policy model (.claude/specs/2026-11-13_machine-network/convergent-policy-model.md).
// The model below is a REFERENCE: a small executable statement of the spec, living in this test file on purpose. It is not exported, not used by production,
// and says nothing about the real store. No I/O, no clock, no dependency: every test passes `now` and a seeded generator.

const DAY = 86_400;
// Max future dating accepted at admission (same figure as the existing not-yet-valid allowance, clockSkew.ts:10).
const SKEW = 120;
// Max admission window of any signed document.
const WMAX = 30 * DAY;
// Retention of a remove: no put older than it can still be admitted after this (spec section 6).
const R = WMAX + 300;
const NOW = 1_800_000_000;
const KEYS = ['a', 'b', 'c'];

type Kind = 'put' | 'remove';
/** One write on one command key. `wid` = id of the document that first signed it (copied unchanged when a whole policy carries it). */
interface Write { key: string; kind: Kind; at: number; wid: string; expires?: number; limit?: number }
/** Legacy whole policy (body version 6 or older): a replacing base layer ordered by version, entries at minus infinity. */
interface Base { version: number; keys: string[] }
interface Doc { id: string; issuedAt: number; notAfter: number; writes: Write[]; base?: Base }
interface State { winners: Map<string, Write>; base: Base; ids: Map<string, string>; floor: number; gen: number }
type Refusal = 'expired' | 'window-too-long' | 'clock-ahead' | 'id-conflict';
interface Result { outcome: 'admitted' | 'duplicate' | `refused:${Refusal}`; shadowed: string[]; ignored: string[] }
type Join = (s: State, w: Write) => boolean;

const rank = (k: Kind): number => (k === 'remove' ? 1 : 0);
/** Total order of two writes of the same key: (at, restriction first, wid). Positive = a wins. */
function cmp(a: Write, b: Write): number {
  if (a.at !== b.at) {
    return a.at - b.at;
  }
  if (rank(a.kind) !== rank(b.kind)) {
    return rank(a.kind) - rank(b.kind);
  }
  return a.wid < b.wid ? -1 : a.wid > b.wid ? 1 : 0;
}

const fresh = (): State => ({ winners: new Map(), base: { version: 0, keys: [] }, ids: new Map(), floor: 0, gen: 0 });

/** Last write per key. */
const lwwJoin: Join = (s, w) => {
  const cur = s.winners.get(w.key);
  if (cur !== undefined && cmp(w, cur) <= 0) {
    return false;
  }
  s.winners.set(w.key, w);
  return true;
};
/** NEGATIVE CONTROL: apply in arrival order (the last document delivered wins). It must not converge. */
const naiveJoin: Join = (s, w) => {
  s.winners.set(w.key, w);
  return true;
};

function gc(s: State): void {
  for (const [k, w] of [...s.winners]) {
    // A remove over a key still held by the legacy base layer must stay: dropping it would show the base entry again.
    if (w.kind === 'remove' && w.at < s.floor && !s.base.keys.includes(k)) {
      s.winners.delete(k);
    }
  }
}

function admit(s: State, d: Doc, now: number, join: Join = lwwJoin): Result {
  const res: Result = { outcome: 'admitted', shadowed: [], ignored: [] };
  const digest = JSON.stringify(d);
  const seen = s.ids.get(d.id);
  if (seen !== undefined) {
    return { ...res, outcome: seen === digest ? 'duplicate' : 'refused:id-conflict' };
  }
  if (now > d.notAfter) {
    return { ...res, outcome: 'refused:expired' };
  }
  if (d.notAfter - d.issuedAt > WMAX) {
    return { ...res, outcome: 'refused:window-too-long' };
  }
  if (d.issuedAt > now + SKEW || d.writes.some((w) => w.at > now + SKEW)) {
    return { ...res, outcome: 'refused:clock-ahead' };
  }
  s.ids.set(d.id, digest);
  s.floor = Math.max(s.floor, now - R);
  let changed = false;
  if (d.base !== undefined && d.base.version > s.base.version) {
    s.base = d.base;
    changed = true;
  }
  for (const w of d.writes) {
    // A put older than the horizon never changes anything: its remove may be forgotten already.
    if (w.kind === 'put' && w.at < s.floor) {
      res.ignored.push(w.key);
      continue;
    }
    if (join(s, w)) {
      changed = true;
    } else if (s.winners.get(w.key) !== w && cmp(w, s.winners.get(w.key)!) !== 0) {
      res.shadowed.push(w.key);
    }
  }
  if (changed) {
    s.gen += 1;
  }
  gc(s);
  return res;
}

/** Moves the horizon without a document (the daemon's own clock). */
function tick(s: State, now: number): void {
  s.floor = Math.max(s.floor, now - R);
  gc(s);
}

function allowed(s: State, key: string, now: number): boolean {
  const w = s.winners.get(key);
  if (w !== undefined) {
    return w.kind === 'put' && (w.expires === undefined || now < w.expires);
  }
  return s.base.keys.includes(key);
}

const canon = (s: State): string => JSON.stringify({ b: s.base, w: [...s.winners.entries()].sort(([x], [y]) => (x < y ? -1 : 1)) });

/** The spec sentence, computed independently of `admit`: per key the greatest write of all documents, base = highest version. */
function oracle(docs: Doc[]): string {
  const best = new Map<string, Write>();
  let base: Base = { version: 0, keys: [] };
  for (const d of docs) {
    if (d.base !== undefined && d.base.version > base.version) {
      base = d.base;
    }
    for (const w of d.writes) {
      const cur = best.get(w.key);
      if (cur === undefined || cmp(w, cur) > 0) {
        best.set(w.key, w);
      }
    }
  }
  return JSON.stringify({ b: base, w: [...best.entries()].sort(([x], [y]) => (x < y ? -1 : 1)) });
}

// ---------- builders and generator ----------

const W = (key: string, kind: Kind, at: number, wid: string, extra: Partial<Write> = {}): Write => ({ key, kind, at, wid, ...extra });
const opDoc = (w: Write, windowDays = 3): Doc => ({ id: w.wid, issuedAt: w.at, notAfter: w.at + windowDays * DAY, writes: [w] });
const policyDoc = (id: string, issuedAt: number, writes: Write[]): Doc => ({ id, issuedAt, notAfter: issuedAt + 7 * DAY, writes });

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

/** n documents, all valid at NOW: ops (add, remove), whole policies copying earlier writes with their own `at`, legacy bases. Timestamps collide on purpose. */
function scenario(seed: number, n: number): Doc[] {
  const r = rng(seed);
  const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
  const pool: Write[] = [];
  const docs: Doc[] = [];
  for (let i = 0; i < n; i++) {
    const roll = r();
    if (roll < 0.12) {
      docs.push({ id: `d${i}`, issuedAt: NOW - 100, notAfter: NOW + DAY, writes: [], base: { version: i + 1, keys: KEYS.filter(() => r() < 0.5) } });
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

/** A delivery order of every document at least once, with `extra` duplicates inserted at random places. */
function orderWithDuplicates(r: () => number, n: number, extra: number): number[] {
  const order = Array.from({ length: n }, (_, i) => i).sort(() => r() - 0.5);
  for (let k = 0; k < extra; k++) order.splice(Math.floor(r() * (order.length + 1)), 0, Math.floor(r() * n));
  return order;
}

function deliver(docs: Doc[], order: number[], now = NOW, join: Join = lwwJoin): State {
  const s = fresh();
  for (const i of order) admit(s, docs[i]!, now, join);
  return s;
}

// ---------- the property ----------

describe('convergence: any order, any duplicate, one final state', () => {
  it('every permutation of 3..6 documents ends in the state the spec sentence defines', () => {
    let bad: string | undefined;
    let runs = 0;
    for (let seed = 1; seed <= 25 && bad === undefined; seed++) {
      const n = 3 + (seed % 4);
      const docs = scenario(seed, n);
      const want = oracle(docs);
      for (const order of permutations(n)) {
        runs++;
        const got = canon(deliver(docs, order));
        if (got !== want) {
          bad = `seed ${seed} order ${order.join(',')}\n got  ${got}\n want ${want}`;
          break;
        }
      }
    }
    expect(bad).toBeUndefined();
    expect(runs).toBeGreaterThan(5_000);
  });

  it('every permutation of 7 documents (few seeds)', () => {
    let bad: string | undefined;
    for (const seed of [101, 102, 103, 104]) {
      const docs = scenario(seed, 7);
      const want = oracle(docs);
      for (const order of permutations(7)) {
        if (canon(deliver(docs, order)) !== want) {
          bad = `seed ${seed} order ${order.join(',')}`;
          break;
        }
      }
    }
    expect(bad).toBeUndefined();
  });

  it('seeded sampling above 7 documents, with duplicates, ends in one state', () => {
    let bad: string | undefined;
    for (let seed = 200; seed < 215 && bad === undefined; seed++) {
      const r = rng(seed);
      const n = 9 + (seed % 3);
      const docs = scenario(seed, n);
      const want = oracle(docs);
      for (let k = 0; k < 40; k++) {
        const order = orderWithDuplicates(r, n, 1 + Math.floor(r() * 6));
        if (canon(deliver(docs, order)) !== want) {
          bad = `seed ${seed} order ${order.join(',')}`;
          break;
        }
      }
    }
    expect(bad).toBeUndefined();
  });

  it('a duplicate changes nothing and is reported as such', () => {
    const s = fresh();
    const d = opDoc(W('a', 'put', NOW - 5, 'o1'));
    expect(admit(s, d, NOW).outcome).toBe('admitted');
    const before = canon(s);
    expect(admit(s, d, NOW).outcome).toBe('duplicate');
    expect(canon(s)).toBe(before);
  });

  it('NEGATIVE CONTROL: applying in arrival order does NOT converge (so the property above can fail)', () => {
    const put = opDoc(W('a', 'put', NOW - 20, 'o1'));
    const rem = opDoc(W('a', 'remove', NOW - 10, 'o2'));
    const finals = new Set([deliver([put, rem], [0, 1], NOW, naiveJoin), deliver([put, rem], [1, 0], NOW, naiveJoin)].map((s) => allowed(s, 'a', NOW)));
    expect(finals.size).toBe(2);
    // The same documents under last-write-wins: one answer.
    const lww = new Set([deliver([put, rem], [0, 1]), deliver([put, rem], [1, 0])].map((s) => allowed(s, 'a', NOW)));
    expect([...lww]).toEqual([false]);
    // And over the generated scenarios the naive rule diverges somewhere (otherwise the generator proves nothing).
    let diverging = 0;
    for (let seed = 1; seed <= 25; seed++) {
      const docs = scenario(seed, 4);
      const finalsNaive = new Set<string>();
      for (const order of permutations(4)) finalsNaive.add(canon(deliver(docs, order, NOW, naiveJoin)));
      if (finalsNaive.size > 1) {
        diverging++;
      }
    }
    expect(diverging).toBeGreaterThan(5);
  });
});

// ---------- named cases ----------

describe('named cases', () => {
  it('sleeping target: ops arrive late after a whole policy; an unread older remove still beats the copied allow, a newer deliberate put beats the remove', () => {
    const r1 = opDoc(W('a', 'remove', NOW - 300, 'r1'));
    // P was signed AFTER r1 but from a stale read: it carries the old allow of `a` with its original timestamp.
    const stale = policyDoc('P1', NOW - 100, [W('a', 'put', NOW - 500, 'old-a'), W('b', 'put', NOW - 100, 'P1')]);
    for (const order of [[0, 1], [1, 0]]) {
      const s = deliver([r1, stale], order);
      expect(allowed(s, 'a', NOW), `order ${order}`).toBe(false);
      expect(allowed(s, 'b', NOW)).toBe(true);
    }
    // P2 deliberately re-allows `a` (new write, newer than r1): the later write wins, whatever arrives first.
    const readd = policyDoc('P2', NOW - 100, [W('a', 'put', NOW - 100, 'P2')]);
    for (const order of [[0, 1], [1, 0]]) expect(allowed(deliver([r1, readd], order), 'a', NOW)).toBe(true);
  });

  it('REJECTED variant S1 (a policy stamps every entry at its issuedAt and removes what it omits) resurrects an unread remove and destroys an unread allow', () => {
    // S1 as an executable counter-example: all keys of the universe are written at issuedAt.
    const s1 = (id: string, issuedAt: number, keep: string[]): Doc => policyDoc(id, issuedAt, KEYS.map((k) => W(k, keep.includes(k) ? 'put' : 'remove', issuedAt, id)));
    const unreadRemove = opDoc(W('a', 'remove', NOW - 300, 'r1'));
    const unreadAllow = opDoc(W('b', 'put', NOW - 200, 'o2'));
    const p = s1('P', NOW - 100, ['a']);
    const s = deliver([unreadRemove, unreadAllow, p], [0, 1, 2]);
    expect(allowed(s, 'a', NOW)).toBe(true);
    expect(allowed(s, 'b', NOW)).toBe(false);
    // Kept model S2: the same intent with copied timestamps and explicit removes touches nothing it did not read.
    const s2 = deliver([unreadRemove, unreadAllow, policyDoc('P', NOW - 100, [W('a', 'put', NOW - 500, 'old-a')])], [0, 1, 2]);
    expect(allowed(s2, 'a', NOW)).toBe(false);
    expect(allowed(s2, 'b', NOW)).toBe(true);
  });

  it('remove then re-add, any order: the later write wins; a re-add stamped before the remove stays removed (the clock consequence)', () => {
    const docs = [opDoc(W('a', 'put', NOW - 300, 'p1')), opDoc(W('a', 'remove', NOW - 200, 'r1')), opDoc(W('a', 'put', NOW - 100, 'p2'))];
    for (const order of permutations(3)) expect(allowed(deliver(docs, order), 'a', NOW), order.join()).toBe(true);
    const behind = [opDoc(W('a', 'remove', NOW - 200, 'r1')), opDoc(W('a', 'put', NOW - 250, 'p3'))];
    for (const order of permutations(2)) expect(allowed(deliver(behind, order), 'a', NOW)).toBe(false);
  });

  it('tie on equal timestamps: the restriction wins, then the lower-order id loses, deterministically', () => {
    const put = opDoc(W('a', 'put', NOW - 10, 'zz'));
    const rem = opDoc(W('a', 'remove', NOW - 10, 'aa'));
    for (const order of permutations(2)) expect(allowed(deliver([put, rem], order), 'a', NOW)).toBe(false);
    // Same kind, same timestamp, different limits: the greater wid wins, in both orders.
    const x = opDoc(W('a', 'put', NOW - 10, 'o1', { limit: 5 }));
    const y = opDoc(W('a', 'put', NOW - 10, 'o2', { limit: 9 }));
    for (const order of permutations(2)) expect(deliver([x, y], order).winners.get('a')?.limit).toBe(9);
  });

  it('wrong clock: a write dated up to SKEW ahead wins over a genuinely later write; beyond SKEW it is refused (documented consequence)', () => {
    // Admin A's clock is 90 s fast: its put (real time before B's remove) carries NOW + 90.
    const fast = opDoc(W('a', 'put', NOW + 90, 'A1'));
    const later = opDoc(W('a', 'remove', NOW - 5, 'B1'));
    for (const order of permutations(2)) expect(allowed(deliver([fast, later], order), 'a', NOW), `order ${order}`).toBe(true);
    // The loss is not silent: the target says which key the incoming write lost on.
    const s = fresh();
    admit(s, fast, NOW);
    expect(admit(s, later, NOW).shadowed).toEqual(['a']);
    // Beyond the allowance: refused, nothing stored, so a far-future dated write cannot be planted.
    const bomb = fresh();
    expect(admit(bomb, opDoc(W('a', 'put', NOW + SKEW + 1, 'A2')), NOW).outcome).toBe('refused:clock-ahead');
    expect(bomb.winners.size).toBe(0);
  });

  it('expired window: a document that arrives after its notAfter changes nothing; the state then differs from the complete set (liveness, not convergence)', () => {
    const rem = { ...opDoc(W('a', 'remove', NOW - 4 * DAY, 'r1')), notAfter: NOW - DAY };
    const put = opDoc(W('a', 'put', NOW - 5 * DAY, 'p1'), 30);
    const s = deliver([put, rem], [1, 0]);
    expect(admit(fresh(), rem, NOW).outcome).toBe('refused:expired');
    // Convergent (same either order) but not the state of the complete set: `a` stays allowed, loudly refused.
    expect(allowed(s, 'a', NOW)).toBe(true);
    expect(allowed(deliver([put, rem], [0, 1]), 'a', NOW)).toBe(true);
    expect(canon(s)).not.toBe(oracle([put, rem]));
    // A window above the maximum is refused too: the retention bound would not hold.
    expect(admit(fresh(), { ...put, id: 'w', notAfter: put.issuedAt + WMAX + 1 }, NOW).outcome).toBe('refused:window-too-long');
  });

  it('replay: a once-valid older document re-sent later cannot undo a newer write, nor widen after the remove was forgotten', () => {
    const put = opDoc(W('a', 'put', NOW - 100, 'p1'), 30);
    const rem = opDoc(W('a', 'remove', NOW - 50, 'r1'));
    const s = deliver([put, rem], [1, 0, 0, 1]);
    expect(allowed(s, 'a', NOW)).toBe(false);
    // Past the retention the remove is forgotten (memory bound) ...
    const later = NOW + R + 10;
    tick(s, later);
    expect(s.winners.size).toBe(0);
    expect(allowed(s, 'a', later)).toBe(false);
    // ... and the old put, carried by a stale whole policy, is ignored by the horizon, not resurrected.
    const stale = policyDoc('P', later - 10, [W('a', 'put', NOW - 100, 'p1')]);
    const res = admit(s, stale, later);
    expect(res.ignored).toEqual(['a']);
    expect(allowed(s, 'a', later)).toBe(false);
  });

  it('tombstone memory is bounded by the retention, except while the legacy base still holds the key', () => {
    const rem = opDoc(W('a', 'remove', NOW - 10, 'r1'));
    const s = deliver([rem], [0]);
    expect(s.winners.size).toBe(1);
    tick(s, NOW - 10 + R - 1);
    expect(s.winners.size).toBe(1);
    tick(s, NOW - 10 + R + 1);
    expect(s.winners.size).toBe(0);
    // With a legacy base that still lists `a`, forgetting the remove would show the base entry again: it is kept.
    const base: Doc = { id: 'B1', issuedAt: NOW - 100, notAfter: NOW + DAY, writes: [], base: { version: 5, keys: ['a'] } };
    const t = deliver([base, rem], [1, 0]);
    expect(allowed(t, 'a', NOW)).toBe(false);
    tick(t, NOW + 10 * R);
    expect(t.winners.size).toBe(1);
    expect(allowed(t, 'a', NOW + 10 * R)).toBe(false);
    // A newer legacy base without `a` ends the need: the tombstone can then go.
    admit(t, { id: 'B2', issuedAt: NOW + 10 * R - 10, notAfter: NOW + 10 * R + DAY, writes: [], base: { version: 6, keys: [] } }, NOW + 10 * R);
    expect(t.winners.size).toBe(0);
  });

  it('restriction ops stay compatible: a remove beats the legacy base layer whatever the order; a newer legacy base replaces the layer, not the remove; a v7 put beats the remove', () => {
    const base5: Doc = { id: 'B5', issuedAt: NOW - 100, notAfter: NOW + DAY, writes: [], base: { version: 5, keys: ['a', 'b'] } };
    const base6: Doc = { id: 'B6', issuedAt: NOW - 90, notAfter: NOW + DAY, writes: [], base: { version: 6, keys: ['a'] } };
    const rem = opDoc(W('a', 'remove', NOW - 50, 'r1'));
    for (const order of permutations(3)) {
      const s = deliver([base5, base6, rem], order);
      expect(allowed(s, 'a', NOW), order.join()).toBe(false);
      expect(allowed(s, 'b', NOW), order.join()).toBe(false);
    }
    const readd = opDoc(W('a', 'put', NOW - 10, 'p2'));
    for (const order of permutations(4)) expect(allowed(deliver([base5, base6, rem, readd], order), 'a', NOW), order.join()).toBe(true);
  });

  it('limits and expiry: a renewal is a newer put; an older remove loses to it; an expired winner is not allowed and does not revive an older write', () => {
    const first = opDoc(W('a', 'put', NOW - 300, 'p1', { expires: NOW + 10, limit: 3 }), 30);
    const renew = opDoc(W('a', 'put', NOW - 100, 'p2', { expires: NOW + 1000, limit: 3 }), 30);
    const rem = opDoc(W('a', 'remove', NOW - 200, 'r1'));
    for (const order of permutations(3)) {
      const s = deliver([first, renew, rem], order);
      expect(allowed(s, 'a', NOW), order.join()).toBe(true);
      expect(allowed(s, 'a', NOW + 1001)).toBe(false);
    }
    const lone = deliver([first], [0]);
    expect(allowed(lone, 'a', NOW + 11)).toBe(false);
    expect(lone.winners.get('a')?.kind).toBe('put');
  });

  it('two admin machines with skew: both machines converge; the write dated later wins even if it was made earlier in real time', () => {
    // A (clock 30 s slow) removes at real time t; B (correct) adds 10 s later in real time: B's put is dated t + 10, A's remove t - 30.
    const a = opDoc(W('a', 'remove', NOW - 130, 'A1'));
    const b = opDoc(W('a', 'put', NOW - 90, 'B1'));
    for (const order of permutations(2)) expect(allowed(deliver([a, b], order), 'a', NOW)).toBe(true);
    // Inversion within the skew: B (slow by 60 s) adds at real t, A removes at t + 10 but is dated earlier than B's stamped put: the add wins.
    const b2 = opDoc(W('a', 'put', NOW - 40, 'B2'));
    const a2 = opDoc(W('a', 'remove', NOW - 50, 'A2'));
    for (const order of permutations(2)) expect(allowed(deliver([a2, b2], order), 'a', NOW)).toBe(true);
  });

  it('rolled-back store: detected by the mirror, converges again if every document is replayed in its window, cannot recover what the relay already deleted', () => {
    const put = opDoc(W('a', 'put', NOW - 300, 'p1'), 30);
    const rem = opDoc(W('a', 'remove', NOW - 200, 'r1'));
    const s = fresh();
    const mirror = { gen: 0 };
    for (const d of [put, rem]) {
      admit(s, d, NOW);
      mirror.gen = Math.max(mirror.gen, s.gen);
    }
    const whole = canon(s);
    // The store is restored from a backup taken after `put` only (a state the real store would also treat as store-rolled-back).
    const restored = fresh();
    admit(restored, put, NOW);
    expect(restored.gen < mirror.gen).toBe(true);
    // (1) The carriers still hold both documents: replay in any order restores exactly the lost state.
    for (const order of [[0, 1], [1, 0], [1, 0, 1]]) {
      const again = fresh();
      admit(again, put, NOW);
      for (const i of order) admit(again, [put, rem][i]!, NOW);
      expect(canon(again)).toBe(whole);
    }
    // (2) The relay copy of `rem` was acknowledged and deleted: only `put` can be replayed. The model alone then allows `a` again (resurrection).
    // That is the case the mirror exists for: the state is refused as rolled back until a signed document repairs it; the model cannot repair it.
    const replayedOnly = fresh();
    admit(replayedOnly, put, NOW);
    expect(allowed(replayedOnly, 'a', NOW)).toBe(true);
    expect(replayedOnly.gen < mirror.gen).toBe(true);
  });

  it('old build and unknown documents are outside the model: a state that never saw a document cannot be reached by reordering the others', () => {
    // Documented limit: the property is over the SET of admitted documents. A document refused (expired, clock-ahead) or never delivered is simply not in the set.
    const docs = [opDoc(W('a', 'put', NOW - 20, 'p1')), opDoc(W('b', 'remove', NOW - 10, 'r1'))];
    const partial = deliver(docs, [0]);
    expect(canon(partial)).not.toBe(oracle(docs));
    expect(canon(partial)).toBe(oracle([docs[0]!]));
  });
});
