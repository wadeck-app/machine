import { describe, expect, it } from 'vitest';
import { Applier } from './applier.js';
import { mulberry32 } from './prng.js';
import { simulate, type ConnEvent, type SimConfig, type SimResult } from './simulator.js';
import { STRATEGIES, STRATEGY_NAMES as REQUIRED } from './strategies.js';
import { makeDoc, randomTimeline, reunion, uuidOf, type Timeline } from './timelines.js';
import type { SimDoc } from './types.js';

// Seeded property tests over random timelines (<= 6 machines, <= 40 events). Each seed runs in milliseconds. Every property runs on every strategy.

const SEEDS = Array.from({ length: 60 }, (_, i) => i + 1);
const DAY = 86_400;

const run = (name: string, tl: Timeline, extra: Partial<SimConfig> = {}, conn: ConnEvent[] = tl.conn): SimResult =>
  simulate({ machines: tl.machines, strategy: STRATEGIES[name]!, trust: 'none', initial: tl.initial, aliasTie: 'rank', ...extra }, conn, tl.msgs);

/** Temporal flooding oracle: who can hold each document if every meeting between awake, linked machines spreads everything (expiry respected, no ack). */
function oracle(tl: Timeline, issued: SimDoc[]): Map<string, Set<string>> {
  const awake = new Set(tl.initial.awake);
  const links = new Set(tl.initial.links.map(([a, b]) => (a < b ? `${a}|${b}` : `${b}|${a}`)));
  const holders = new Map<string, Set<string>>();
  type E = { t: number; i: number; run: () => void };
  const evs: E[] = [];
  tl.conn.forEach((e, i) =>
    evs.push({
      t: e.t,
      i,
      run: () => {
        if (e.type === 'wake') {
          awake.add(e.node);
        } else if (e.type === 'sleep') {
          awake.delete(e.node);
        } else if (e.type === 'link') {
          links.add(e.a < e.b ? `${e.a}|${e.b}` : `${e.b}|${e.a}`);
        } else {
          links.delete(e.a < e.b ? `${e.a}|${e.b}` : `${e.b}|${e.a}`);
        }
      },
    }),
  );
  tl.msgs.forEach((m, k) =>
    evs.push({
      t: m.t,
      i: tl.conn.length + k,
      run: () => {
        const d = issued[k]!;
        holders.set(d.id, new Set([m.by]));
      },
    }),
  );
  evs.sort((a, b) => a.t - b.t || a.i - b.i);
  const spread = (t: number): void => {
    const parent = new Map<string, string>();
    const find = (x: string): string => {
      let r = x;
      while ((parent.get(r) ?? r) !== r) r = parent.get(r)!;
      return r;
    };
    for (const l of links) {
      const [a, b] = l.split('|') as [string, string];
      if (awake.has(a) && awake.has(b)) {
        parent.set(find(a), find(b));
      }
    }
    for (const d of issued) {
      const h = holders.get(d.id);
      if (h === undefined || t > d.expiresAt) {
        continue;
      }
      const roots = new Set([...h].filter((n) => awake.has(n)).map(find));
      for (const n of awake) if (roots.has(find(n))) {
        h.add(n);
      }
    }
  };
  spread(evs[0]?.t ?? 0);
  for (const e of evs) {
    e.run();
    spread(e.t);
  }
  return holders;
}

/** The state an addressee must end in: every document addressed to it applied in canonical order, plus the revocations learned from the whole network. */
function canonicalState(self: string, docs: SimDoc[], allDocs: SimDoc[]) {
  const a = new Applier({ self, aliasTie: 'rank' });
  const now = Math.min(...allDocs.map((d) => d.expiresAt));
  for (const d of [...docs].sort((x, y) => x.issuedAt - y.issuedAt || (x.id < y.id ? -1 : 1))) {
    a.apply(d, now);
    a.retryPending(now);
  }
  a.mergeRevocations(allDocs.filter((d) => d.kind === 'revocation').flatMap((d) => d.inner.entries ?? []));
  return a.state();
}

const withoutIds = (s: ReturnType<Applier['state']>) => ({ ...s, policy: s.policy === null ? null : { version: s.policy.version } });

describe.each(REQUIRED)('%s: properties over random timelines', (name) => {
  it('P1 eventual delivery: every addressee connected through any chain of meetings to a holder handles (or holds pending) the document', () => {
    const failures: string[] = [];
    let reachable = 0;
    for (const seed of SEEDS) {
      const tl = randomTimeline(seed, { kinds: ['peer', 'aliases', 'self-registration', 'notice-recipients', 'policy'] });
      const r = run(name, tl);
      const reached = oracle(tl, r.issued);
      for (const d of r.issued) {
        if (!reached.get(d.id)?.has(d.to)) {
          continue;
        }
        reachable++;
        const n = r.nodes[d.to]!;
        if (n.handled[d.id] === undefined && !n.pendingIds.includes(d.id)) {
          failures.push(`seed ${seed}: ${d.kind} ${d.id} for ${d.to.slice(0, 4)} reachable but not delivered`);
        }
      }
    }
    expect(failures).toEqual([]);
    expect(reachable, 'the property must exercise real deliveries').toBeGreaterThan(50);
  });

  it('P2 order independence: any permutation and duplication of the arrivals gives the same installed state (applier level), and the network ends in that state', () => {
    const failures: string[] = [];
    for (const seed of SEEDS) {
      const tl = randomTimeline(seed, { ttl: 7 * DAY });
      // Everyone meets everyone right after the last event: no document expired yet, so the final state is a function of the set of documents.
      const conn = [...tl.conn, ...reunion(tl, tl.lastT + 10)];
      const r = run(name, tl, { horizon: tl.lastT + 100 }, conn);
      const prng = mulberry32(seed * 7919);
      for (const m of tl.machines) {
        const mine = r.issued.filter((d) => d.to === m);
        const expected = JSON.stringify(withoutIds(canonicalState(m, mine, r.issued)));
        if (JSON.stringify(withoutIds(r.nodes[m]!.installed)) !== expected) {
          failures.push(`seed ${seed}: network state of ${m.slice(0, 4)} differs from the canonical state`);
        }
        for (let k = 0; k < 3; k++) {
          const arrivals = mine.flatMap((d) => Array.from({ length: 1 + Math.floor(prng() * 3) }, () => d));
          for (let i = arrivals.length - 1; i > 0; i--) {
            const j = Math.floor(prng() * (i + 1));
            [arrivals[i], arrivals[j]] = [arrivals[j]!, arrivals[i]!];
          }
          const a = new Applier({ self: m, aliasTie: 'rank' });
          const now = Math.min(...r.issued.map((d) => d.expiresAt), Infinity);
          for (const d of arrivals) {
            a.apply(d, now);
            a.retryPending(now);
          }
          a.mergeRevocations(r.issued.filter((d) => d.kind === 'revocation').flatMap((d) => d.inner.entries ?? []));
          if (JSON.stringify(withoutIds(a.state())) !== expected) {
            failures.push(`seed ${seed}: permutation ${k} for ${m.slice(0, 4)} differs`);
          }
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it('P3 idempotence: no document is installed twice, and nothing is dropped before its ack or expiry', () => {
    for (const seed of SEEDS) {
      const tl = randomTimeline(seed);
      const r = run(name, tl);
      for (const n of Object.values(r.nodes)) {
        for (const [id, count] of Object.entries(n.installs)) expect(count, `seed ${seed} document ${id}`).toBe(1);
        expect(n.counters.droppedUnacked, `seed ${seed}`).toBe(0);
      }
    }
  });

  it('P4 storage: a quota is never exceeded; after the ack reaches the holders nothing is kept; after expiry nothing but a bounded constant is kept', () => {
    for (const seed of SEEDS) {
      const tl = randomTimeline(seed, { events: 40, kinds: ['peer', 'aliases'] });
      const small = run(name, tl, { quotas: { perAddressee: 3, total: 8, bytes: 8 * 1500 } });
      expect(small.metrics.maxHeldDocs, `seed ${seed}`).toBeLessThanOrEqual(8);
      for (const n of Object.values(small.nodes)) expect(n.heldBytes).toBeLessThanOrEqual(8 * 1500);

      const ttlTl = randomTimeline(seed, { ttl: 7 * DAY });
      const conn = [...ttlTl.conn, ...reunion(ttlTl, ttlTl.lastT + 10)];
      const acked = run(name, ttlTl, { horizon: ttlTl.lastT + 100 }, conn);
      for (const [m, n] of Object.entries(acked.nodes)) expect(n.held, `seed ${seed} node ${m.slice(0, 4)} after every ack`).toEqual([]);
      const expired = run(name, ttlTl, { horizon: ttlTl.lastT + 40 * DAY, periodSeconds: DAY }, conn);
      for (const n of Object.values(expired.nodes)) expect(n.knowledgeBytes, `seed ${seed}`).toBeLessThanOrEqual(tl.machines.length * 160);
    }
  });

  it('P5 partitions: concurrent documents converge to one state, conflicts are resolved by one rule everywhere and reported', () => {
    const failures: string[] = [];
    let conflictGroups = 0;
    for (const seed of SEEDS) {
      const tl = randomTimeline(seed, { ttl: 7 * DAY, concurrent: true, kinds: ['peer', 'aliases', 'policy', 'self-registration'] });
      const conn = [...tl.conn, ...reunion(tl, tl.lastT + 10)];
      const r = run(name, tl, { horizon: tl.lastT + 100 }, conn);
      const prints = new Set(Object.values(r.nodes).map((n) => JSON.stringify(n.held)));
      if (prints.size !== 1) {
        failures.push(`seed ${seed}: replicas do not converge (${prints.size} different held sets)`);
      }
      for (const m of tl.machines) {
        const mine = r.issued.filter((d) => d.to === m);
        const canon = canonicalState(m, mine, r.issued);
        if (JSON.stringify(withoutIds(r.nodes[m]!.installed)) !== JSON.stringify(withoutIds(canon))) {
          failures.push(`seed ${seed}: state of ${m.slice(0, 4)} is not the canonical one`);
        }
        // Expected conflicts: documents for this machine sharing (kind, serial) or (policy, baseVersion).
        const groups = new Map<string, Set<string>>();
        for (const d of mine) {
          const key = d.kind === 'policy' ? `policy:${d.inner.baseVersion}` : d.kind === 'peer' || d.kind === 'revocation' ? undefined : `${d.kind}:${d.inner.serial}`;
          if (key === undefined) {
            continue;
          }
          groups.set(key, (groups.get(key) ?? new Set()).add(d.id));
        }
        const expected = [...groups.entries()].filter(([, ids]) => ids.size > 1).map(([key, ids]) => `${key}=${[...ids].sort().join(',')}`).sort();
        conflictGroups += expected.length;
        const actual = r.nodes[m]!.conflicts.map((c) => `${c.kind === 'policy' ? 'policy' : c.kind}:${c.key}=${c.ids.join(',')}`).sort();
        if (JSON.stringify(expected) !== JSON.stringify(actual)) {
          failures.push(`seed ${seed}: conflicts of ${m.slice(0, 4)} expected ${JSON.stringify(expected)} got ${JSON.stringify(actual)}`);
        }
      }
    }
    expect(failures).toEqual([]);
    expect(conflictGroups, 'the property must exercise real conflicts').toBeGreaterThan(10);
  });

  it('P6 revocation wins: whatever the order, no machine ends up trusting a registration that a revocation covers, and the revocations are the union of all lists', () => {
    for (const seed of SEEDS) {
      const tl = randomTimeline(seed, { ttl: 7 * DAY, kinds: ['peer', 'revocation'] });
      const conn = [...tl.conn, ...reunion(tl, tl.lastT + 10)];
      const r = run(name, tl, { horizon: tl.lastT + 100 }, conn);
      const union: Record<string, number> = {};
      for (const d of r.issued) for (const e of d.inner.entries ?? []) union[e.uuid] = Math.max(union[e.uuid] ?? 0, e.serial);
      for (const [m, n] of Object.entries(r.nodes)) {
        expect(n.installed.revoked, `seed ${seed} node ${m.slice(0, 4)}`).toEqual(Object.fromEntries(Object.entries(union).sort(([a], [b]) => (a < b ? -1 : 1))));
        for (const [subject, serial] of Object.entries(n.installed.peers)) expect(serial, `seed ${seed}: ${m.slice(0, 4)} trusts ${subject.slice(0, 4)}`).toBeGreaterThan(union[subject] ?? 0);
      }
    }
  });
});

describe('where the proposal of peer-fallback.md "replace-newer per (addressee, kind) by issuedAt" is unsafe (measured, all strategies)', () => {
  const [X, Y, K, T] = ['X', 'Y', 'K', 'T'].map(uuidOf) as [string, string, string, string];
  const M1 = uuidOf('M1');
  const M2 = uuidOf('M2');
  const base: Omit<SimConfig, 'strategy'> = { machines: [X, Y, K, T], trust: 'none', initial: { awake: [X, Y, K], links: [[X, K], [Y, K], [K, T]] } };

  describe.each(REQUIRED)('%s', (name) => {
    it('partitioned revocations: the carrier keeps both lists with replaceNewer off, loses the older one (and the revocation of M1) with it on', () => {
      const msgs = [
        { t: 100, by: X, to: T, kind: 'revocation' as const, inner: { entries: [{ uuid: M1, serial: 1 }] } },
        { t: 200, by: Y, to: T, kind: 'revocation' as const, inner: { entries: [{ uuid: M2, serial: 1 }] } },
      ];
      const conn: ConnEvent[] = [{ t: 300, type: 'sleep', node: X }, { t: 300, type: 'sleep', node: Y }, { t: 400, type: 'wake', node: T }];
      const off = simulate({ ...base, strategy: STRATEGIES[name]!, replaceNewer: false }, conn, msgs);
      expect(off.nodes[T]!.installed.revoked).toEqual(Object.fromEntries([[M1, 1], [M2, 1]].sort(([a], [b]) => (a! < b! ? -1 : 1))));
      const on = simulate({ ...base, strategy: STRATEGIES[name]!, replaceNewer: true }, conn, msgs);
      expect(on.nodes[T]!.installed.revoked[M1]).toBeUndefined();
    });

    it('a policy chain: with replaceNewer on, version 2 reaches the target without version 1 and waits for it forever', () => {
      const msgs = [
        { t: 100, by: X, to: T, kind: 'policy' as const, inner: { version: 1, baseVersion: 0, content: 'one' } },
        { t: 200, by: X, to: T, kind: 'policy' as const, inner: { version: 2, baseVersion: 1, content: 'two' } },
      ];
      const conn: ConnEvent[] = [{ t: 300, type: 'sleep', node: X }, { t: 400, type: 'wake', node: T }];
      const off = simulate({ ...base, strategy: STRATEGIES[name]!, replaceNewer: false }, conn, msgs);
      expect(off.nodes[T]!.installed.policy?.version).toBe(2);
      const on = simulate({ ...base, strategy: STRATEGIES[name]!, replaceNewer: true }, conn, msgs);
      expect(on.nodes[T]!.installed.policy).toBeNull();
      expect(on.nodes[T]!.pending).toBe(true);
    });
  });
});

describe('the generator is deterministic and bounded', () => {
  it('same seed, same timeline; at most 6 machines and 40 events', () => {
    for (const seed of [1, 2, 3, 50]) {
      const a = randomTimeline(seed);
      expect(JSON.stringify(randomTimeline(seed))).toBe(JSON.stringify(a));
      expect(a.machines.length).toBeLessThanOrEqual(6);
      expect(a.conn.length + a.msgs.length).toBeLessThanOrEqual(40);
    }
    expect(makeDoc).toBeTypeOf('function');
  });
});
