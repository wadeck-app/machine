import { describe, expect, it } from 'vitest';
import { generateSigningKeyPair } from '../keys.js';
import { Applier } from './apply.js';
import { compareBallots, randomizedBackoffMs } from './ballot.js';
import { verifyCertificate, type DecisionCertificate } from './certificate.js';
import { MemoryApplyStore, MemoryCounterStore, MemoryDecidedStore, MemoryVoterStore } from './memoryStores.js';
import type { AcceptMsg, AcceptReply, PrepareMsg, PrepareReply } from './messages.js';
import { OrderedLog } from './orderedLog.js';
import { Proposer, type PrepareOutcome, type Transport } from './proposer.js';
import { hashSlotValue, majority, type SlotValue } from './slotValue.js';
import type { SlotVoterState } from './stores.js';
import { Voter } from './voter.js';
import { cmd, GENESIS } from './testCluster.js';

// Seeded property tests of the ordered log core: 3-5 voters, a fake network that delays, reorders, drops and duplicates messages, concurrent proposers, voter restarts and crashes
// between persist and reply. Everything (faults, backoff, timing) comes from one seeded PRNG (mulberry32), so a failing seed replays exactly:
//   PAXOS_PROPERTY_SEED=<n> npx vitest run src/log/paxosProperty.test.ts
// The scheduler is single-threaded and runs ONE message handler at a time to completion (a voter call is never interleaved with another call on the same voter): this models a daemon that serializes
// voter calls. A daemon that does NOT serialize them is not covered here.
// LIVENESS is not a property (Paxos has none under drops); only the smoke group checks that a fair network decides everything.

const DEFAULT_SEEDS = 60;
const MAX_STEPS = 40_000;
const SET_SLOTS = 16;

const envSeed = process.env.PAXOS_PROPERTY_SEED;
const SEEDS: number[] = envSeed !== undefined && envSeed !== '' ? [parseSeed(envSeed)] : Array.from({ length: DEFAULT_SEEDS }, (_, i) => i + 1);

function parseSeed(s: string): number {
  const n = Number(s);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`PAXOS_PROPERTY_SEED must be a whole number, got "${s}": fix the variable or unset it`);
  }
  return n;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// One key pool for every run (key generation is not what is tested).
const KEY_POOL = Array.from({ length: 5 }, () => generateSigningKeyPair());

type Mode = 'uniform' | 'varying' | 'fair';

interface SimNode {
  id: string;
  voterStore: MemoryVoterStore;
  counterStore: MemoryCounterStore;
  decidedStore: MemoryDecidedStore;
  applyStore: MemoryApplyStore;
  log: OrderedLog;
  voter: Voter;
  proposer: Proposer;
  applier: Applier;
  /** The external tool effects of this machine (survive a restart): proposalIds in execution order. */
  executed: string[];
}

interface Stats {
  steps: number;
  decidedSlots: number;
  restarts: number;
  crashes: number;
  submitted: number;
  decidedCommands: number;
  safetyViolations: number;
  attempts: number;
  strict: boolean;
}

interface Cfg {
  n: number;
  proposers: number;
  perProposer: number;
  drop: number;
  dup: number;
  maxDelay: number;
  timeout: number;
  crashAfterSave: number;
  failSave: number;
  restarts: number;
}

async function simulate(seed: number, mode: Mode): Promise<Stats> {
  const rng = mulberry32(seed * 7919 + (mode === 'uniform' ? 1 : mode === 'varying' ? 2 : 3));
  const pick = (lo: number, hi: number): number => lo + Math.floor(rng() * (hi - lo + 1));
  const n = [3, 3, 4, 5][pick(0, 3)]!;
  const cfg: Cfg =
    mode === 'fair'
      ? { n, proposers: pick(2, Math.min(n, 3)), perProposer: 2, drop: 0, dup: 0, maxDelay: 20, timeout: 100_000, crashAfterSave: 0, failSave: 0, restarts: 0 }
      : { n, proposers: pick(2, Math.min(n, 3)), perProposer: rng() < 0.3 ? 2 : 1, drop: rng() * 0.15, dup: rng() * 0.25, maxDelay: pick(5, 40), timeout: pick(30, 80), crashAfterSave: rng() * 0.08, failSave: rng() * 0.04, restarts: pick(0, 5) };
  const ids = Array.from({ length: n }, (_, i) => `m${i + 1}`);
  const keys = new Map(ids.map((id, i) => [id, KEY_POOL[i]!]));
  const resolveKey = (id: string): string | undefined => keys.get(id)?.publicKey;
  const clock = { now: GENESIS.at + 10 };
  let step = 0;
  const fail = (what: string): never => {
    throw new Error(`seed=${seed} step=${step} mode=${mode}: ${what}`);
  };

  // voting set of every node and slot: all machines, or (varying) a random subset of at least a majority (the machines this node believes awake)
  const close = mode === 'varying' && rng() < 0.6;
  const sets = new Map<string, string[][]>();
  for (const id of ids) {
    const perSlot: string[][] = [];
    for (let s = 0; s < SET_SLOTS; s++) {
      if (mode !== 'varying') {
        perSlot.push(ids);
        continue;
      }
      const size = close ? pick(n - 1, n) : pick(majority(n), n);
      const shuffled = [...ids].sort(() => rng() - 0.5);
      perSlot.push(shuffled.slice(0, size).sort());
    }
    sets.set(id, perSlot);
  }
  // Two majorities of sets A and B are GUARANTEED to intersect only when maj(A) + maj(B) > |A u B|. When that holds for every pair of sets of the run, Paxos agreement holds as in the uniform case
  // and is asserted ("strict" run). Otherwise (disjoint majorities possible: D-LOG-10 accepted residual) agreement is NOT asserted: a certificate intersecting another one is NOT enough,
  // see the comment of the varying group.
  const allSets = [...sets.values()].flat();
  const guaranteed = allSets.every((a) => allSets.every((b) => majority(a.length) + majority(b.length) > new Set([...a, ...b]).size));
  const strict = mode !== 'varying' || guaranteed;
  const setOf = (id: string, slot: number): readonly string[] => sets.get(id)![Math.min(slot, SET_SLOTS) - 1]!;

  const tools = new Map<string, string[]>(ids.map((id) => [id, []]));
  const nodes = new Map<string, SimNode>();
  const build = (id: string, prior?: SimNode): SimNode => {
    const voterStore = prior?.voterStore ?? new MemoryVoterStore();
    const counterStore = prior?.counterStore ?? new MemoryCounterStore();
    const decidedStore = prior?.decidedStore ?? new MemoryDecidedStore();
    const applyStore = prior?.applyStore ?? new MemoryApplyStore();
    const executed = tools.get(id)!;
    const votingSetFor = (slot: number): readonly string[] => setOf(id, slot);
    const log = new OrderedLog({ store: decidedStore, genesis: GENESIS, votingSetFor, resolveKey });
    const voter = new Voter({ self: id, privateKeyPkcs8: keys.get(id)!.privateKeyPkcs8, store: voterStore, log, genesis: GENESIS, votingSetFor, clock: () => clock.now, skewSeconds: () => 120, checkCommand: () => ({ ok: true }) });
    const proposer = new Proposer({ self: id, counterStore, votingSetFor, resolveKey });
    const applier = new Applier({ log, store: applyStore, canRerun: true, handler: async (ctx) => (executed.push(ctx.proposalId), { state: 'done' }) });
    return { id, voterStore, counterStore, decidedStore, applyStore, log, voter, proposer, applier, executed };
  };
  for (const id of ids) nodes.set(id, build(id));
  const node = (id: string): SimNode => nodes.get(id)!;

  // ---- virtual-time scheduler
  let now = 0;
  let seq = 0;
  const events: { t: number; seq: number; fn: () => Promise<boolean | void> | boolean | void }[] = [];
  const schedule = (delay: number, fn: () => Promise<boolean | void> | boolean | void): void => void events.push({ t: now + delay, seq: seq++, fn });
  const delay = (): number => 1 + Math.floor(rng() * cfg.maxDelay);
  // a message: dropped, delayed (so reordered), maybe duplicated
  const net = (deliver: () => Promise<boolean | void> | boolean | void): void => {
    if (rng() < cfg.drop) {
      return;
    }
    schedule(delay(), deliver);
    if (rng() < cfg.dup) {
      schedule(delay(), deliver);
    }
  };
  const sleep = (ms: number): Promise<void> => new Promise((resolve) => schedule(ms, resolve));
  const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

  const stats: Stats = { steps: 0, decidedSlots: 0, restarts: 0, crashes: 0, submitted: 0, decidedCommands: 0, safetyViolations: 0, attempts: 0, strict };

  // ---- invariant state
  const submitted = new Map<string, string>();
  const slotValues = new Map<number, { hash: string; by: string }>();
  const checkedCursor = new Map<string, number>(ids.map((id) => [id, 0]));
  const prevVoterState = new Map<string, Map<number, SlotVoterState>>(ids.map((id) => [id, new Map()]));

  function checkVoterMonotone(): void {
    for (const id of ids) {
      const prev = prevVoterState.get(id)!;
      for (const [slot, cur] of node(id).voterStore.slots) {
        const old = prev.get(slot);
        if (old === cur) {
          continue;
        }
        if (cur.promised !== undefined && cur.accepted !== undefined && compareBallots(cur.promised, cur.accepted.ballot) < 0) {
          fail(`voter ${id} slot ${slot}: promised ballot is below its accepted ballot`);
        }
        if (old !== undefined) {
          if (old.promised !== undefined && (cur.promised === undefined || compareBallots(cur.promised, old.promised) < 0)) {
            fail(`voter ${id} slot ${slot}: promised ballot went down or was forgotten`);
          }
          if (old.accepted !== undefined) {
            if (cur.accepted === undefined) {
              fail(`voter ${id} slot ${slot}: an accepted value was forgotten`);
            }
            const c = compareBallots(cur.accepted!.ballot, old.accepted.ballot);
            if (c < 0) {
              fail(`voter ${id} slot ${slot}: accepted ballot went down`);
            }
            if (c === 0 && hashSlotValue(cur.accepted!.value) !== hashSlotValue(old.accepted.value)) {
              fail(`voter ${id} slot ${slot}: two values accepted at the same ballot`);
            }
          }
        }
        prev.set(slot, cur);
      }
    }
  }

  async function checkDecided(): Promise<void> {
    for (const id of ids) {
      const nd = node(id);
      const last = await nd.decidedStore.last();
      for (let i = (checkedCursor.get(id) ?? 0) + 1; i <= last; i++) {
        const e = await nd.decidedStore.get(i);
        if (e === undefined) {
          return fail(`node ${id}: hole at decided slot ${i} (cursor ${last})`);
        }
        const hash = hashSlotValue(e.value);
        // (4) certificate valid against the holder's voting set and a strict majority of it
        const v = verifyCertificate(e.certificate, { votingSet: setOf(id, i), resolveKey, value: e.value });
        if (!v.ok) {
          fail(`node ${id} slot ${i}: stored certificate does not verify (${v.reason}): ${v.message}`);
        } else if (v.signers.length < majority(setOf(id, i).length)) {
          fail(`node ${id} slot ${i}: certificate below a strict majority`);
        }
        if (e.certificate.slot !== i || e.value.index !== i) {
          fail(`node ${id} slot ${i}: value or certificate carries another slot`);
        }
        // (5) validity: a command somebody submitted, unaltered
        const want = submitted.get(e.value.command.proposalId);
        if (want === undefined) {
          fail(`node ${id} slot ${i}: decided a command that nobody submitted (${e.value.command.proposalId})`);
        } else if (want !== JSON.stringify(e.value.command)) {
          fail(`node ${id} slot ${i}: decided command differs from the submitted one`);
        }
        const known = slotValues.get(i);
        // (1) agreement (strict runs: same voting set everywhere, or sets whose majorities always intersect)
        if (strict && known !== undefined && known.hash !== hash) {
          fail(`slot ${i} decided with two values: node ${known.by} and node ${id}`);
        }
        if (known === undefined) {
          slotValues.set(i, { hash, by: id });
          stats.decidedSlots++;
        }
      }
      checkedCursor.set(id, last);
    }
  }

  // (2) every executed sequence equals the dedupe (first occurrence) of the decided prefix up to the applied cursor, in order; and a prefix of the same global order (agreement + that)
  async function checkApplied(): Promise<void> {
    for (const id of ids) {
      const nd = node(id);
      const cursor = nd.applyStore.cursor;
      const seen = new Set<string>();
      const expected: string[] = [];
      for (let i = 1; i <= cursor; i++) {
        const e = await nd.decidedStore.get(i);
        if (e === undefined) {
          return fail(`node ${id}: applied cursor ${cursor} beyond the decided log`);
        }
        const p = e.value.command.proposalId;
        if (!seen.has(p)) {
          seen.add(p);
          expected.push(p);
        }
      }
      if (new Set(nd.executed).size !== nd.executed.length) {
        fail(`node ${id}: a proposalId was executed twice: ${nd.executed.join(',')}`);
      }
      if (JSON.stringify(nd.executed) !== JSON.stringify(expected)) {
        fail(`node ${id}: executed [${nd.executed.join(',')}] is not the in-order dedupe of its decided prefix [${expected.join(',')}]`);
      }
    }
  }

  // ---- node actions
  const learnAt = async (id: string, value: SlotValue, certificate: DecisionCertificate): Promise<void> => {
    try {
      await node(id).log.decide(value.index, certificate, value);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.startsWith('SAFETY VIOLATION')) {
        stats.safetyViolations++;
        if (strict) {
          fail(`node ${id}: ${msg}`);
        }
        return;
      }
      // a hole (slot not next) is normal; a refused certificate is normal with differing voting sets only
      if (msg.includes('is not decided here yet')) {
        return;
      }
      if (mode === 'varying' && (msg.includes('refused (') || msg.includes('prev does not match'))) {
        return;
      }
      fail(`node ${id}: decide(${value.index}) threw: ${msg}`);
    }
  };

  const restart = async (id: string): Promise<void> => {
    stats.restarts++;
    const before = new Map<number, SlotVoterState>();
    for (const [s, st] of node(id).voterStore.slots) before.set(s, st);
    nodes.set(id, build(id, node(id)));
    // (3) a restarted voter answers from its store: a prepare below any promise it made must be a nack naming at least that promise, never a promise
    for (const [slot, st] of before) {
      if (st.promised === undefined) {
        continue;
      }
      const r = await node(id).voter.handlePrepare({ slot, ballot: { counter: 0, proposer: '~probe' } });
      if (r.kind === 'promise') {
        fail(`voter ${id} slot ${slot}: after a restart it promised ballot 0 although it had promised ${JSON.stringify(st.promised)}`);
      }
      if (r.kind === 'nack' && compareBallots(r.promised, st.promised) < 0) {
        fail(`voter ${id} slot ${slot}: after a restart it reports promised ${JSON.stringify(r.promised)}, below ${JSON.stringify(st.promised)}`);
      }
    }
  };

  // one voter call with possible disk failure or crash after persist (state written, no reply)
  async function callVoter<R>(to: string, fn: (v: Voter) => Promise<R>): Promise<R | undefined> {
    const st = node(to).voterStore;
    const r = rng();
    let crashed = false;
    if (r < cfg.crashAfterSave) {
      st.afterSave = () => {
        crashed = true;
        throw new Error('crash between persist and reply (simulated)');
      };
    } else if (r < cfg.crashAfterSave + cfg.failSave) {
      st.failSave = true;
    }
    try {
      return await fn(node(to).voter);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!msg.includes('could not persist')) {
        fail(`voter ${to} threw unexpectedly: ${msg}`);
      }
      if (crashed) {
        stats.crashes++;
        await restart(to);
      }
      return undefined;
    } finally {
      st.afterSave = undefined;
      st.failSave = false;
    }
  }

  function rpc<R>(to: string, call: (v: Voter) => Promise<R>): Promise<R | undefined> {
    return new Promise((resolve) => {
      let done = false;
      // returns false when nothing happened (late timeout or duplicate reply): the scheduler then skips the settle and the checks of that step
      const finish = (r: R | undefined): boolean => {
        if (done) {
          return false;
        }
        done = true;
        resolve(r);
        return true;
      };
      schedule(cfg.timeout, () => finish(undefined));
      net(async () => {
        const reply = await callVoter(to, call);
        if (reply !== undefined) {
          net(() => finish(reply));
        }
      });
    });
  }

  const transportFor = (): Transport => ({
    prepare: (to: string, m: PrepareMsg): Promise<PrepareReply | undefined> => rpc(to, (v) => v.handlePrepare(m)),
    accept: (to: string, m: AcceptMsg): Promise<AcceptReply | undefined> => rpc(to, (v) => v.handleAccept(m)),
  });

  const broadcastDecision = (from: string, value: SlotValue, certificate: DecisionCertificate): void => {
    for (const to of ids) if (to !== from) {
      net(() => learnAt(to, value, certificate));
    }
  };

  // ---- proposers
  let tasksOpen = 0;
  const taskErrors: string[] = [];
  const gaveUp: string[] = [];
  const backoff = (): number => randomizedBackoffMs({ minMs: 1, maxMs: 40 }, rng);

  async function proposeCommand(pid: string, proposalId: string): Promise<boolean> {
    let seen = 0;
    for (let attempt = 0; attempt < 25; attempt++) {
      stats.attempts++;
      const nd = node(pid);
      if ((await nd.log.slotOfProposal(proposalId)) !== undefined) {
        return true;
      }
      const last = await nd.log.decidedCursor();
      const value: SlotValue = { index: last + 1, prev: await nd.log.hashBefore(last + 1), at: clock.now, command: cmd(proposalId) };
      const t = transportFor();
      const learned = async (o: { certificate: DecisionCertificate; value: SlotValue }): Promise<void> => {
        await learnAt(pid, o.value, o.certificate);
        broadcastDecision(pid, o.value, o.certificate);
      };
      const prep: PrepareOutcome = await nd.proposer.prepare(value.index, t, value, { seenCounter: seen });
      if (prep.kind === 'decided') {
        await learned(prep);
        continue;
      }
      if (prep.kind === 'nacked') {
        seen = prep.highest.counter;
      }
      if (prep.kind !== 'ready') {
        await sleep(backoff());
        continue;
      }
      const acc = await node(pid).proposer.accept(value.index, prep.ballot, prep.value, t);
      if (acc.kind === 'decided') {
        await learned(acc);
      } else {
        if (acc.kind === 'nacked') {
          seen = acc.highest.counter;
        }
        await sleep(backoff());
      }
    }
    return false;
  }

  const proposerIds = ids.slice(0, cfg.proposers);
  for (const pid of proposerIds) {
    const own = Array.from({ length: cfg.perProposer }, (_, k) => `${pid}:c${k + 1}`);
    for (const p of own) submitted.set(p, JSON.stringify(cmd(p)));
    stats.submitted += own.length;
    tasksOpen++;
    schedule(pick(0, 20), () => {
      void (async () => {
        try {
          for (const p of own) if (!(await proposeCommand(pid, p))) {
            gaveUp.push(p);
          }
        } catch (e) {
          taskErrors.push(`proposer ${pid}: ${e instanceof Error ? e.message : String(e)}`);
        } finally {
          tasksOpen--;
        }
      })();
    });
  }

  // anti-entropy: a node fetches the next decided slot of a peer (over the same faulty network) and applies what it holds
  const syncEvent = (): void => {
    if (tasksOpen === 0) {
      return;
    }
    const a = ids[pick(0, n - 1)]!;
    const b = ids[pick(0, n - 1)]!;
    if (a !== b) {
      net(async () => {
        const next = (await node(a).log.decidedCursor()) + 1;
        const e = await node(b).log.get(next);
        if (e !== undefined) {
          net(() => learnAt(a, e.value, e.certificate));
        }
      });
    }
    net(async () => {
      await node(a).applier.applyNext();
    });
    schedule(pick(5, 25), syncEvent);
  };
  schedule(10, syncEvent);
  for (let k = 0; k < cfg.restarts; k++) {
    const who = ids[pick(0, n - 1)]!;
    schedule(pick(5, 400), () => restart(who));
  }

  // ---- run until quiescent
  let decidedTotal = 0;
  while (events.length > 0) {
    if (step >= MAX_STEPS) {
      fail(`not quiescent after ${MAX_STEPS} steps (${events.length} events left, ${tasksOpen} proposers open)`);
    }
    let best = 0;
    for (let i = 1; i < events.length; i++) if (events[i]!.t < events[best]!.t || (events[i]!.t === events[best]!.t && events[i]!.seq < events[best]!.seq)) {
      best = i;
    }
    const ev = events.splice(best, 1)[0]!;
    now = ev.t;
    step++;
    if ((await ev.fn()) === false) {
      continue;
    }
    await tick();
    if (taskErrors.length > 0) {
      fail(taskErrors[0]!);
    }
    checkVoterMonotone();
    // decided entries never change once put, so the scan is needed only when some log grew
    const total = ids.reduce((a, id) => a + node(id).decidedStore.entries.size, 0);
    if (total !== decidedTotal) {
      decidedTotal = total;
      await checkDecided();
    }
  }
  stats.steps = step;

  // drain: every node applies everything it decided
  for (const id of ids) while ((await node(id).applier.applyNext()).kind === 'applied') step++;
  checkVoterMonotone();
  await checkDecided();
  await checkApplied();

  // (2) prefix: agreement per slot (checked at every step) plus no hole in any node's log means every decided log is a prefix of the same global sequence
  const decidedIds = new Set<string>();
  for (const id of ids) for (const e of node(id).decidedStore.entries.values()) decidedIds.add(e.value.command.proposalId);
  stats.decidedCommands = decidedIds.size;

  if (mode === 'fair') {
    // smoke only: a fair network without drops, crashes or restarts decides every command
    if (gaveUp.length > 0) {
      fail(`fair network: proposers gave up on ${gaveUp.join(', ')}`);
    }
    for (const p of submitted.keys()) if (!decidedIds.has(p)) {
      fail(`fair network: ${p} was never decided`);
    }
  }
  return stats;
}

const t0 = Date.now();
const totals = { runs: 0, steps: 0, slots: 0, restarts: 0, crashes: 0, violations: 0, attempts: 0, strict: 0 };
const record = (s: Stats): void => {
  totals.runs++;
  totals.steps += s.steps;
  totals.slots += s.decidedSlots;
  totals.restarts += s.restarts;
  totals.crashes += s.crashes;
  totals.violations += s.safetyViolations;
  totals.attempts += s.attempts;
  if (s.strict) {
    totals.strict++;
  }
};

describe('ordered log: seeded property tests (same voting set everywhere)', () => {
  it.each(SEEDS)('seed %i: agreement, applied prefix and once, voter monotone, certificates, validity', async (seed) => {
    const s = await simulate(seed, 'uniform');
    record(s);
    expect(s.safetyViolations).toBe(0);
  });
});

describe('ordered log: smoke (fair network decides everything)', () => {
  it.each(SEEDS.slice(0, 4))('seed %i: no drop, no crash: every command decided', async (seed) => {
    record(await simulate(seed, 'fair'));
  });
});

// D-LOG-10: the voting set is the reached set and differs between nodes. ALWAYS asserted: certificate validity against the holder's set (strict majority), validity of values, apply once per
// node, per-node chain. Agreement (one value per slot) is asserted only on runs where every pair of voting sets has majorities that must intersect ("strict" runs, about 60%).
// NOT asserted (accepted residual risk): two values decided through DISJOINT majorities of different sets, and the SAFETY VIOLATION throw of decide() on a node holding the other value
// (counted, not failed). NOTE: "two values decided through certificates that INTERSECT" is NOT an invariant of differing sets: seed 6 of the first draft of this suite (sets of 5 and of 3 machines)
// decided v1 by {m1,m3,m5} at ballot 1/m3 and v2 by {m2,m3} at ballot 1/m2; the prepare quorum of the second proposer was disjoint from the first certificate, m3 signed both only by timing.
describe('ordered log: differing voting sets between nodes', () => {
  it.each(SEEDS.slice(0, 14))('seed %i: certificates valid, agreement when majorities intersect', async (seed) => {
    record(await simulate(seed, 'varying'));
  });
});

describe('summary', () => {
  it('prints totals', () => {
    console.info(`paxosProperty: ${totals.runs} runs (${totals.strict} with agreement asserted), ${totals.steps} steps, ${totals.attempts} proposer attempts, ${totals.slots} slots, ${totals.restarts} restarts, ${totals.crashes} crashes after persist, ${totals.violations} tolerated decide violations (varying sets), ${Date.now() - t0} ms since load`);
    expect(totals.runs).toBeGreaterThan(0);
  });
});

