import { describe, expect, it } from 'vitest';
import { selectPush } from './carryRound.js';
import { partition, s3Revocation, s4Duplicates, s5Hostile, story, type Scenario } from './replication/scenarios.js';
import { simulate, type ConnEvent, type SimConfig, type SimResult } from './replication/simulator.js';
import { STRATEGIES } from './replication/strategies.js';
import { IdSetReplica } from './replication/strategyIdSet.js';
import { randomTimeline, reunion } from './replication/timelines.js';
import type { Outgoing, Summary, StrategyDeps, StrategyFactory } from './replication/types.js';

// Oracle test (carriers.md section 8): the REAL document selection of the round planner (`selectPush`), plugged into the replication simulator in place of
// the diff of strategy A (`replication/strategyIdSet.ts`), must give the same held, installed and handled state on the same seeds and scenarios.
// Everything else (stores, acks, quotas, applier) is the simulator's own: only the choice of the frames to send is under test.

interface IdSetPayload {
  held: string[];
  tomb: string[];
}

class PlannerReplica extends IdSetReplica {
  readonly name: string = 'planner';

  diff(theirs: Summary): Outgoing {
    const base = super.diff(theirs);
    const p = theirs.payload as IdSetPayload | undefined;
    if (p === undefined) {
      return base;
    }
    const local = [...this.store.values()];
    // A tombstone of strategy A is keyed by id only: it covers the local document of that id, whoever the addressee is.
    const peerAcked = local.filter((d) => p.tomb.includes(d.id)).map((d) => ({ to: d.to, id: d.id }));
    const { selected, truncated } = selectPush({ peer: NO_PEER, local, peerHeld: new Set(p.held), peerAcked, max: this.deps.maxDocsPerSync });
    const byId = new Map(local.map((d) => [d.id, d]));
    return { docs: selected.map((v) => byId.get(v.id)!), acks: base.acks, truncated };
  }
}

// The summary of strategy A does not name the peer. The planner only uses it to serve the addressee first, which changes the order, not the set: a value
// that matches no machine keeps the comparison on the set.
const NO_PEER = 'no-peer';

const planner: StrategyFactory = (deps: StrategyDeps) => new PlannerReplica(deps);
const SEEDS = Array.from({ length: 60 }, (_, i) => i + 1);

const view = (r: SimResult) =>
  Object.fromEntries(
    Object.entries(r.nodes).map(([m, n]) => [m, { held: n.held, installed: n.installed, handled: Object.keys(n.handled).sort(), installs: n.installs, pending: n.pendingIds }]),
  );

const both = (cfg: Omit<SimConfig, 'strategy'>, conn: ConnEvent[], msgs: Parameters<typeof simulate>[2]) => ({
  oracle: simulate({ ...cfg, strategy: STRATEGIES['id-set']! }, conn, msgs),
  real: simulate({ ...cfg, strategy: planner }, conn, msgs),
});

describe('planner equals strategy A', () => {
  it('on 60 random timelines (held, installed, handled, installs, pending; same number of documents sent)', () => {
    let sent = 0;
    for (const seed of SEEDS) {
      const tl = randomTimeline(seed);
      const { oracle, real } = both({ machines: tl.machines, trust: 'none', initial: tl.initial, aliasTie: 'rank' }, tl.conn, tl.msgs);
      expect(view(real), `seed ${seed}`).toEqual(view(oracle));
      expect(real.metrics.docsSent, `seed ${seed}`).toBe(oracle.metrics.docsSent);
      sent += oracle.metrics.docsSent;
    }
    expect(sent, 'the comparison must exercise real transfers').toBeGreaterThan(200);
  });

  it('on 60 random timelines that end with everybody meeting (full convergence)', () => {
    for (const seed of SEEDS) {
      const tl = randomTimeline(seed, { ttl: 7 * 86_400, concurrent: true });
      const conn = [...tl.conn, ...reunion(tl, tl.lastT + 10)];
      const { oracle, real } = both({ machines: tl.machines, trust: 'none', initial: tl.initial, aliasTie: 'rank', horizon: tl.lastT + 100 }, conn, tl.msgs);
      expect(view(real), `seed ${seed}`).toEqual(view(oracle));
    }
  });

  const scenarios: Array<[string, Scenario]> = [
    ['S-1 story, presented trust', story({ trust: 'presented' })],
    ['S-1 story, pinned trust, B first', story({ trust: 'pinned', order: 'B-first' })],
    ['S-1 story, with the relay', story({ trust: 'presented', relay: true })],
    ['S-3 revocation', s3Revocation()],
    ['S-4 duplicates', s4Duplicates()],
    ['S-5 hostile peer, forged acks and replays', s5Hostile('forge-replay')],
    ['S-5 hostile peer, drops', s5Hostile('drop')],
    ['partition and merge', partition()],
  ];
  for (const [label, sc] of scenarios) {
    it(`on scenario ${label}`, () => {
      const { oracle, real } = both(sc.cfg, sc.conn, sc.msgs);
      expect(view(real)).toEqual(view(oracle));
      expect(real.metrics.docsSent).toBe(oracle.metrics.docsSent);
    });
  }

  it('the comparison can fail: a planner that sends nothing differs from strategy A', () => {
    class Mute extends PlannerReplica {
      diff(theirs: Summary): Outgoing {
        return { docs: [], acks: super.diff(theirs).acks };
      }
    }
    let differing = 0;
    for (const seed of SEEDS) {
      const tl = randomTimeline(seed);
      const cfg = { machines: tl.machines, trust: 'none' as const, initial: tl.initial, aliasTie: 'rank' as const };
      const a = simulate({ ...cfg, strategy: STRATEGIES['id-set']! }, tl.conn, tl.msgs);
      const b = simulate({ ...cfg, strategy: (d: StrategyDeps) => new Mute(d) }, tl.conn, tl.msgs);
      if (JSON.stringify(view(a)) !== JSON.stringify(view(b))) {
        differing++;
      }
    }
    expect(differing).toBeGreaterThan(10);
  });
});
