import { describe, expect, it } from 'vitest';
import { Applier } from './applier.js';
import { mulberry32 } from './prng.js';
import { partition, runScenario, s3Revocation, s4Duplicates, s5Hostile, story, type Scenario } from './scenarios.js';
import { STRATEGY_NAMES as REQUIRED } from './strategies.js';
import type { SimDoc } from './types.js';

// The named scenarios S-1..S-7 of peer-fallback.md, the user story, and the partition scenarios. Each one runs on every strategy.

const peersOf = (r: ReturnType<typeof runScenario>, id: string) => Object.keys(r.nodes[id]!.installed.peers).sort();

describe.each(REQUIRED)('%s', (name) => {
  describe('S-1 / user story: A, B, C known; C asleep; A, B asleep; C wakes; D joins C; C approves; C sleeps; A wakes first; B wakes and sees A only', () => {
    it('presented-registration trust: A and B install D, D installs A and B, nothing is lost, only the sleeping C still holds copies', () => {
      const sc = story({ trust: 'presented' });
      const { A, B, C, D } = sc.n as Record<string, string>;
      const r = runScenario(sc, name);
      expect(peersOf(r, A!)).toContain(D);
      expect(peersOf(r, B!)).toContain(D);
      expect(peersOf(r, D!)).toEqual([A, B, C].sort());
      expect(r.nodes[D!]!.installed.selfRegistration).not.toBeNull();
      expect(r.nodes[D!]!.installed.policy?.version).toBe(1);
      for (const m of [A!, B!, D!]) expect(r.nodes[m]!.held, `held at ${m.slice(0, 4)}`).toEqual([]);
      expect(r.nodes[C!]!.held.length).toBeGreaterThan(0);
    });

    it('the order of the installs is visible in time: B (which only sees A) gets its documents after A got them from D', () => {
      const sc = story({ trust: 'presented' });
      const early = runScenario(sc, name, {}, 1500);
      const { A, B } = sc.n as Record<string, string>;
      expect(peersOf(early, A!)).toContain(sc.n['D']);
      expect(peersOf(early, B!)).not.toContain(sc.n['D']);
    });

    it('PINNED trust (today): D is unknown to A and B, so D cannot hand anything over; nothing is installed and nothing is wrong until C wakes again', () => {
      const sc = story({ trust: 'pinned' });
      const { A, B, C, D } = sc.n as Record<string, string>;
      const stuck = runScenario(sc, name, {}, 4000);
      expect(peersOf(stuck, A!)).not.toContain(D);
      expect(peersOf(stuck, B!)).not.toContain(D);
      expect(stuck.metrics.refusedLinks).toBeGreaterThan(0);
      expect(stuck.nodes[D!]!.held.length).toBe(2);
      const back = runScenario(story({ trust: 'pinned', cReturnsAt: 5000 }), name);
      expect(peersOf(back, A!)).toContain(D);
      expect(peersOf(back, B!)).toContain(D);
      expect(peersOf(back, D!)).toEqual([A, B, C].sort());
    });
  });

  it('S-2: B wakes BEFORE A (carriers asleep or out of reach): B has nothing, no wrong state; once A wakes the end state is the one of S-1', () => {
    const first = story({ trust: 'presented' });
    const second = story({ trust: 'presented', order: 'B-first' });
    const { A, B } = second.n as Record<string, string>;
    const mid = runScenario(second, name, {}, 1500);
    expect(peersOf(mid, B!)).not.toContain(second.n['D']);
    expect(mid.nodes[B!]!.installed.policy).toBeNull();
    const r1 = runScenario(first, name);
    const r2 = runScenario(second, name);
    for (const m of [A!, B!, second.n['D']!]) expect(r2.nodes[m]!.installed).toEqual(r1.nodes[m]!.installed);
  });

  it('S-3: C revokes D while A is asleep and B holds a stale peer document for D: revocation wins whatever the order', () => {
    const sc = s3Revocation();
    const { A, B, C, D } = sc.n as Record<string, string>;
    const r = runScenario(sc, name);
    for (const m of [A!, B!, C!]) {
      expect(peersOf(r, m)).not.toContain(D);
      expect(r.nodes[m]!.installed.revoked).toEqual({ [D!]: 1 });
    }
    expect(r.nodes[A!]!.conflicts).toEqual([]);
  });

  it('S-4: the same document reaches A directly, through B and through the relay inbox: installed once, carriers delete after the signed ack', () => {
    const sc = s4Duplicates();
    const { A, B, C } = sc.n as Record<string, string>;
    const r = runScenario(sc, name);
    expect(peersOf(r, A!)).toEqual([B]);
    expect(Object.values(r.nodes[A!]!.installs)).toEqual([1]);
    expect(r.nodes[B!]!.held).toEqual([]);
    expect(r.nodes[C!]!.held).toEqual([]);
    expect(r.metrics.duplicates).toBeGreaterThanOrEqual(1);
  });

  describe('S-5: a hostile peer', () => {
    it('forged ack and replay: the carrier keeps the documents, the old policy is not re-applied, the addressee ends at version 2, a replay does not resurrect', () => {
      const sc = s5Hostile('forge-replay');
      const { K, T } = sc.n as Record<string, string>;
      const mid = runScenario(sc, name, {}, 150);
      expect(mid.nodes[K!]!.held).toHaveLength(2);
      expect(mid.nodes[K!]!.counters.rejectedAcks).toBeGreaterThan(0);
      const r = runScenario(sc, name);
      expect(r.nodes[T!]!.installed.policy?.version).toBe(2);
      for (const count of Object.values(r.nodes[T!]!.installs)) expect(count).toBe(1);
      expect(r.nodes[K!]!.held).toEqual([]);
      expect(r.nodes[T!]!.counters.rejectedAcks + r.nodes[K!]!.counters.rejectedAcks).toBeGreaterThan(0);
    });

    it('a peer that drops: the documents arrive from another carrier', () => {
      const sc = s5Hostile('drop');
      const { T } = sc.n as Record<string, string>;
      expect(runScenario(sc, name, {}, 250).nodes[T!]!.installed.policy).toBeNull();
      expect(runScenario(sc, name).nodes[T!]!.installed.policy?.version).toBe(2);
    });
  });

  it('S-6: no relay at all gives the same end state as with a relay copy of every document', () => {
    const none = story({ trust: 'presented' });
    const withRelay = story({ trust: 'presented', relay: true });
    const a = runScenario(none, name);
    const b = runScenario(withRelay, name);
    for (const m of none.cfg.machines) expect(b.nodes[m]!.installed).toEqual(a.nodes[m]!.installed);
    expect(b.metrics.duplicates).toBeGreaterThan(a.metrics.duplicates);
  });

  it('S-7: any permutation and duplication of the arrivals of S-1 and S-3 gives the same final state for every addressee', () => {
    for (const sc of [story({ trust: 'presented' }), s3Revocation()]) {
      const r = runScenario(sc, name);
      const prng = mulberry32(2024);
      for (const m of sc.cfg.machines) {
        const mine = r.issued.filter((d: SimDoc) => d.to === m);
        const expected = JSON.stringify(r.nodes[m]!.installed);
        for (let k = 0; k < 20; k++) {
          const arrivals = mine.flatMap((d) => Array.from({ length: 1 + Math.floor(prng() * 3) }, () => d));
          for (let i = arrivals.length - 1; i > 0; i--) {
            const j = Math.floor(prng() * (i + 1));
            [arrivals[i], arrivals[j]] = [arrivals[j]!, arrivals[i]!];
          }
          const a = new Applier({ self: m, aliasTie: 'rank', trusted: (sc.cfg.initialTrust ?? []).flatMap(([x, y]) => (x === m ? [y] : y === m ? [x] : [])) });
          for (const d of arrivals) {
            a.apply(d, d.issuedAt);
            a.retryPending(d.issuedAt);
          }
          // What this machine learned by the peer catch-up (no document) is part of its final state: the order of the documents must not change the result.
          a.mergeRevocations(Object.entries(r.nodes[m]!.installed.revoked).map(([uuid, serial]) => ({ uuid, serial })));
          expect(JSON.stringify(a.state()), `${m.slice(0, 4)} permutation ${k}`).toBe(expected);
        }
      }
    }
  });

  describe('partition: A,B | C,D, each side approves a new machine (E by A, F by C), then they merge', () => {
    const sc: Scenario = partition();
    const n = sc.n as Record<string, string>;
    const { A, B, C, D, E, F } = n as Record<'A' | 'B' | 'C' | 'D' | 'E' | 'F', string>;

    it('before the merge each side only knows its own new machine', () => {
      const r = runScenario(sc, name, { aliasTie: 'rank' }, 2900);
      expect(peersOf(r, B)).toContain(E);
      expect(peersOf(r, B)).not.toContain(F);
      expect(peersOf(r, D)).toContain(F);
      expect(peersOf(r, D)).not.toContain(E);
    });

    it('after the merge everybody trusts E and F, except that E and F are not paired until somebody signs for them (a gap the merge cannot fill by itself)', () => {
      const r = runScenario(sc, name, { aliasTie: 'rank' }, 3900);
      for (const m of [A, B, C, D]) {
        expect(peersOf(r, m)).toContain(E);
        expect(peersOf(r, m)).toContain(F);
      }
      expect(peersOf(r, E)).not.toContain(F);
      expect(peersOf(r, F)).not.toContain(E);
    });

    it('after the reconciliation (A signs E<->F) all six machines trust every other one, hold nothing, and have the same replica knowledge', () => {
      const r = runScenario(sc, name, { aliasTie: 'rank' });
      for (const m of [A, B, C, D, E, F]) {
        expect(peersOf(r, m), m.slice(0, 4)).toEqual([A, B, C, D, E, F].filter((x) => x !== m).sort());
        expect(r.nodes[m]!.held, `held at ${m.slice(0, 4)}`).toEqual([]);
      }
      expect(new Set(Object.values(r.nodes).map((x) => JSON.stringify(x.installed.revoked))).size).toBe(1);
    });

    it('concurrent aliases with the same serial: reported at every machine both sides could address, one deterministic winner (highest id) with the rank rule', () => {
      const ranked = runScenario(sc, name, { aliasTie: 'rank' });
      for (const m of [A, B, C, D]) {
        expect(ranked.nodes[m]!.conflicts.filter((c) => c.kind === 'aliases'), m.slice(0, 4)).toHaveLength(1);
        const group = ranked.nodes[m]!.conflicts.find((c) => c.kind === 'aliases')!.ids;
        expect(ranked.nodes[m]!.installed.aliases?.id).toBe([...group].sort().at(-1));
      }
      // E and F were unknown to the other side: only one document each, nothing to report.
      for (const m of [E, F]) expect(ranked.nodes[m]!.conflicts).toEqual([]);
    });

    it('concurrent policies for B (same base): B installs the first to arrive, the other is reported with both ids', () => {
      const r = runScenario(sc, name, { aliasTie: 'rank' });
      const conflicts = r.nodes[B]!.conflicts.filter((c) => c.kind === 'policy');
      expect(conflicts).toHaveLength(1);
      expect(conflicts[0]!.ids).toHaveLength(2);
      expect(conflicts[0]!.ids).toContain(r.nodes[B]!.installed.policy!.id);
    });
  });
});
