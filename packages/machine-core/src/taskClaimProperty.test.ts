// MACH-171 step 4, FIRST test: seeded property test of the quorum claim (distributed-mode.md 6.3, section 11 "argued, not model-checked").
// Small and bounded on purpose: fixed seeds, 3 to 5 machines, <= 40 events per scenario. No crypto: grants carry a fake signature.
import { describe, expect, it } from 'vitest';
import {
  LEASE_SECONDS,
  VOTER_LATE_SECONDS,
  admitClaim,
  buildClaimWrite,
  collectQuorum,
  decideGrant,
  emptyVoterState,
  taskView,
  claimVerdict,
  type Grant,
  type NetworkCtx,
  type TaskView,
  type VoterReply,
  type VoterState,
} from './taskClaim.js';
import { admitTaskWrite, canonicalReplicated, emptyReplicatedStore, mergeReplicatedStores, planSync, summaryOf, writesFor, type ReplicatedStore, type TaskWrite } from './replicatedStore.js';

const TASK = 'T1';
const T0 = 1_000_000;

/** mulberry32 */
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

const sigOf = (g: Omit<Grant, 'sig'>): string => `sig(${g.voter}|${g.task}|${g.epoch}|${g.claimant}|${g.grantedAt})`;
const sign = (g: Omit<Grant, 'sig'>): Grant => ({ ...g, sig: sigOf(g) });

interface Machine {
  readonly id: string;
  store: ReplicatedStore;
  voter: VoterState;
  awake: boolean;
  comp: number;
}
interface Msg {
  readonly from: string;
  readonly to: string;
  readonly write: TaskWrite;
}

function netCtx(ids: readonly string[], k: number): NetworkCtx {
  return { k, machines: ids.map((id) => ({ id })), verifyGrant: (g) => g.sig === sigOf(g), hasTaskRight: () => true };
}

interface Run {
  readonly machines: Machine[];
  readonly claims: TaskWrite[];
  readonly results: TaskWrite[];
  readonly net: NetworkCtx;
  now: number;
}

function simulate(seed: number, n: number, k: number, events: number): Run {
  const r = rng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const ids = Array.from({ length: n }, (_, i) => `m${i}`);
  const net = netCtx(ids, k);
  const machines: Machine[] = ids.map((id) => ({ id, store: emptyReplicatedStore(), voter: emptyVoterState(), awake: true, comp: 0 }));
  const run: Run = { machines, claims: [], results: [], net, now: T0 };
  let inflight: Msg[] = [];
  let seq = 0;
  const reachableFrom = (m: Machine): Machine[] => machines.filter((x) => x.awake && x.comp === m.comp);
  const view = (m: Machine): TaskView => taskView(m.store, TASK, net, run.now);

  const ingest = (m: Machine, w: TaskWrite): void => {
    m.store = admitTaskWrite(m.store, w, run.now).state;
  };
  const publish = (m: Machine, w: TaskWrite): void => {
    ingest(m, w);
    for (const o of machines) if (o !== m) inflight.push({ from: m.id, to: o.id, write: w });
  };

  /** Asks every reachable voter (its own state, persisted before the grant leaves) for (epoch, claimant); returns the replies. */
  const askVoters = (m: Machine, epoch: number): Map<string, VoterReply> => {
    const replies = new Map<string, VoterReply>();
    for (const v of reachableFrom(m)) {
      const out = decideGrant(v.voter, { task: TASK, epoch, claimant: m.id, now: run.now }, taskView(v.store, TASK, net, run.now), net.hasTaskRight);
      // Persisted BEFORE the answer is used.
      v.voter = out.voter;
      replies.set(v.id, out.decision.kind === 'grant' ? { kind: 'grant', grant: sign({ ...out.decision.grant, voter: v.id }) } : out.decision);
    }
    return replies;
  };

  const tryClaim = (m: Machine): void => {
    const vw = view(m);
    const epoch = vw.nextEpoch;
    const q = collectQuorum({ k, task: TASK, epoch, claimant: m.id, machines: net.machines, replies: askVoters(m, epoch), verifyGrant: net.verifyGrant });
    if (q.kind !== 'granted') return;
    const w = buildClaimWrite({ task: TASK, epoch, worker: m.id, at: run.now, claimedAt: run.now, wid: `${m.id}:${seq++}`, grants: q.grants });
    run.claims.push(w);
    publish(m, w);
  };

  const tryRenew = (m: Machine): void => {
    const vw = view(m);
    if (vw.winner === undefined || vw.winner.worker !== m.id || false) return;
    const replies = askVoters(m, vw.winner.epoch);
    const ack = [...replies.values()].find((x): x is Extract<VoterReply, { kind: 'grant' }> => x.kind === 'grant');
    if (ack === undefined) return;
    const prev = vw.winner;
    const w = buildClaimWrite({ task: TASK, epoch: prev.epoch, worker: m.id, at: run.now, claimedAt: prev.claimedAt, wid: prev.wid, grants: prev.grants, ack: ack.grant });
    run.claims.push(w);
    publish(m, w);
  };

  const tryResult = (m: Machine): void => {
    // A worker writes a result for the epoch it believes it holds, even a stale one (fencing must absorb it).
    const mine = [...run.claims].reverse().find((c) => c.origin === m.id);
    if (mine === undefined) return;
    const epoch = (mine.payload as { epoch: number }).epoch;
    const w: TaskWrite = { key: `task/${TASK}/result/${epoch}/${m.id}`, kind: 'put', at: run.now, wid: `${m.id}:${seq++}`, origin: m.id, payload: { verdict: 'ok' } };
    run.results.push(w);
    publish(m, w);
  };

  const deliverSome = (): void => {
    const ready = inflight.filter((x) => {
      const a = machines.find((m) => m.id === x.from)!;
      const b = machines.find((m) => m.id === x.to)!;
      return b.awake && a.comp === b.comp;
    });
    if (ready.length === 0) return;
    const msg = pick(ready);
    ingest(machines.find((m) => m.id === msg.to)!, msg.write);
    // Messages may be duplicated; the others stay in flight.
    if (r() > 0.2) inflight = inflight.filter((x) => x !== msg);
  };

  for (let e = 0; e < events; e++) {
    run.now += r() < 0.15 ? 100 + Math.floor(r() * 500) : 1 + Math.floor(r() * 40);
    const m = pick(machines);
    const roll = r();
    if (roll < 0.28 && m.awake) tryClaim(m);
    else if (roll < 0.38 && m.awake) tryRenew(m);
    else if (roll < 0.46 && m.awake) tryResult(m);
    else if (roll < 0.56) m.awake = !m.awake;
    else if (roll < 0.66) {
      // A new split: every machine takes one of two sides.
      for (const x of machines) x.comp = r() < 0.5 ? 0 : 1;
    } else deliverSome();
  }

  // Heal: everyone awake, one side, every pending message delivered in random order (with duplicates), then one pairwise sync round.
  for (const x of machines) {
    x.awake = true;
    x.comp = 0;
  }
  const rest = [...inflight, ...inflight.filter(() => r() < 0.3)];
  while (rest.length > 0) {
    const msg = rest.splice(Math.floor(r() * rest.length), 1)[0]!;
    ingest(machines.find((m) => m.id === msg.to)!, msg.write);
  }
  for (const a of machines) {
    for (const b of machines) {
      if (a === b) continue;
      const p = planSync(summaryOf(a.store), summaryOf(b.store));
      for (const w of writesFor(b.store, p.ask)) ingest(a, w);
    }
  }
  return run;
}

const SEEDS = Array.from({ length: 40 }, (_, i) => 1000 + i * 37);
const view0 = (run: Run): TaskView => taskView(run.machines[0]!.store, TASK, run.net, run.now);

describe('quorum claim property: seeded arrivals, sleeps and network splits', () => {
  it('(c) every machine converges to the same store and the same derived task once all messages are delivered', () => {
    for (const n of [3, 4, 5]) {
      for (const k of [2, Math.floor(n / 2) + 1]) {
        for (const seed of SEEDS) {
          const run = simulate(seed + n, n, k, 40);
          const canon = new Set(run.machines.map((m) => canonicalReplicated(m.store)));
          expect(canon.size, `n=${n} k=${k} seed=${seed + n}`).toBe(1);
          const views = new Set(run.machines.map((m) => JSON.stringify(taskView(m.store, TASK, run.net, run.now))));
          expect(views.size, `views n=${n} k=${k} seed=${seed + n}`).toBe(1);
        }
      }
    }
  });

  it('(a) K a strict majority: at most one worker holds admissible claims for a given (task, epoch)', () => {
    let epochsWithClaims = 0;
    for (const n of [3, 4, 5]) {
      const k = Math.floor(n / 2) + 1;
      for (const seed of SEEDS) {
        const run = simulate(seed * 3 + n, n, k, 40);
        const workersByEpoch = new Map<number, Set<string>>();
        for (const c of run.claims) {
          const a = admitClaim(c, run.net, run.now);
          if (!a.ok) continue;
          const set = workersByEpoch.get(a.claim.epoch) ?? new Set<string>();
          set.add(a.claim.worker);
          workersByEpoch.set(a.claim.epoch, set);
        }
        for (const [epoch, set] of workersByEpoch) {
          epochsWithClaims++;
          expect([...set], `n=${n} k=${k} seed=${seed * 3 + n} epoch=${epoch}`).toHaveLength(1);
        }
      }
    }
    // The property is not vacuous: claims did happen.
    expect(epochsWithClaims).toBeGreaterThan(50);
  });

  it('(b) K=2: the winner is the lowest (claimedAt, wid) of the highest admissible epoch, on every machine, and the losers are told', () => {
    let doubles = 0;
    for (const n of [4, 5]) {
      for (const seed of SEEDS) {
        const run = simulate(seed * 7 + n, n, 2, 40);
        const adm = run.claims.flatMap((c) => {
          const a = admitClaim(c, run.net, run.now);
          return a.ok ? [a.claim] : [];
        });
        if (adm.length === 0) continue;
        const top = Math.max(...adm.map((c) => c.epoch));
        const atTop = adm.filter((c) => c.epoch === top);
        if (new Set(atTop.map((c) => c.worker)).size > 1) doubles++;
        const expected = [...atTop].sort((x, y) => x.claimedAt - y.claimedAt || (x.wid < y.wid ? -1 : x.wid > y.wid ? 1 : 0))[0]!;
        for (const m of run.machines) {
          const vw = taskView(m.store, TASK, run.net, run.now);
          expect(vw.winner?.worker, `n=${n} seed=${seed * 7 + n} machine=${m.id}`).toBe(expected.worker);
          expect(vw.winner?.epoch).toBe(top);
          for (const c of atTop) {
            if (c.worker !== expected.worker) expect(claimVerdict(vw, c.worker, top).kind).toBe('lost');
          }
        }
      }
    }
    // The split case really happens in the random runs (else the property says nothing about K=2).
    expect(doubles).toBeGreaterThan(0);
  });

  it('(d) a result counts only for the winning epoch and its worker, whatever stale results were written', () => {
    for (const n of [3, 5]) {
      for (const seed of SEEDS) {
        const run = simulate(seed * 11 + n, n, 2, 40);
        const vw = view0(run);
        if (vw.result !== undefined) {
          expect(vw.winner, 'a result without a winner').toBeDefined();
          expect(vw.result.origin).toBe(vw.winner!.worker);
          expect(vw.result.key).toBe(`task/${TASK}/result/${vw.winner!.epoch}/${vw.winner!.worker}`);
        }
      }
    }
  });
});

describe('quorum claim: scripted lease expiry (d)', () => {
  it('the lease running blocks epoch+1 until leaseUntil+120 s; then epoch 2 is claimable and the old result is ignored', () => {
    const ids = ['a', 'b', 'c'];
    const net = netCtx(ids, 2);
    const voters = new Map(ids.map((id) => [id, emptyVoterState()]));
    let store = emptyReplicatedStore();
    const ask = (claimant: string, epoch: number, now: number): VoterReply[] =>
      ids.map((id) => {
        const out = decideGrant(voters.get(id)!, { task: TASK, epoch, claimant, now }, taskView(store, TASK, net, now), net.hasTaskRight);
        voters.set(id, out.voter);
        return out.decision.kind === 'grant' ? { kind: 'grant', grant: sign({ ...out.decision.grant, voter: id }) } : out.decision;
      });
    const claim = (claimant: string, epoch: number, now: number, up: string[]) => {
      const replies = new Map<string, VoterReply>();
      ask(claimant, epoch, now).forEach((x, i) => {
        if (up.includes(ids[i]!)) replies.set(ids[i]!, x);
      });
      return collectQuorum({ k: 2, task: TASK, epoch, claimant, machines: net.machines, replies, verifyGrant: net.verifyGrant });
    };

    const q1 = claim('a', 1, T0, ids);
    expect(q1.kind).toBe('granted');
    if (q1.kind !== 'granted') return;
    store = admitTaskWrite(store, buildClaimWrite({ task: TASK, epoch: 1, worker: 'a', at: T0, claimedAt: T0, wid: 'a:1', grants: q1.grants }), T0).state;
    expect(taskView(store, TASK, net, T0 + 1).status).toBe('claimed');

    // a dies. Before leaseUntil + 120 s, b is refused by the voters.
    const early = T0 + LEASE_SECONDS + VOTER_LATE_SECONDS - 1;
    expect(claim('b', 2, early, ['b', 'c']).kind).toBe('refused');
    // Exactly at leaseUntil + 120 s the voters regrant (they refused above without recording a grant for epoch 2).
    const late = T0 + LEASE_SECONDS + VOTER_LATE_SECONDS;
    const q2 = claim('b', 2, late, ['b', 'c']);
    expect(q2.kind).toBe('granted');
    if (q2.kind !== 'granted') return;
    store = admitTaskWrite(store, buildClaimWrite({ task: TASK, epoch: 2, worker: 'b', at: late, claimedAt: late, wid: 'b:1', grants: q2.grants }), late).state;
    // The old worker wakes up and writes its result for epoch 1: ignored. The result of epoch 2 by b counts.
    store = admitTaskWrite(store, { key: `task/${TASK}/result/1/a`, kind: 'put', at: late + 5, wid: 'a:9', origin: 'a', payload: { verdict: 'stale' } }, late + 5).state;
    expect(taskView(store, TASK, net, late + 6).result).toBeUndefined();
    expect(taskView(store, TASK, net, late + 6).winner?.epoch).toBe(2);
    expect(taskView(store, TASK, net, late + 6).orphanResults).toEqual([`task/${TASK}/result/1/a`]);
    store = admitTaskWrite(store, { key: `task/${TASK}/result/2/b`, kind: 'put', at: late + 9, wid: 'b:9', origin: 'b', payload: { verdict: 'ok' } }, late + 9).state;
    const v = taskView(store, TASK, net, late + 10);
    expect(v.status).toBe('done');
    expect(v.result?.origin).toBe('b');
  });
});

void mergeReplicatedStores;
