import { describe, expect, it } from 'vitest';
import {
  GENERATION_PATTERN,
  StoreError,
  assessStore,
  collectGarbage,
  commitGeneration,
  loadNewestGeneration,
  readMirror,
  type CommitOptions,
} from './policyGenerations.js';
import { FakeStoreFs, SimulatedCrash, fakeEnv, type FakeEnv } from './storeFsFake.js';

// Random interleavings of writers, garbage collection, loaders, temp sweeps, injected access-denied errors and power cuts on the fake file system. A writer is
// PREEMPTED at a random file system call by another actor (this is how a frozen process is modelled in a synchronous program). Invariant: every acknowledged
// commit is present in the highest generation after any interleaving (no lost update), the loader never answers none or damaged, and after a power cut (POSIX)
// the store never looks rolled back. The PRNG is seeded: a failing seed reproduces.

const DIR = '/cfg';
const MIRROR = '/cfg/policy-state.json';
const OPTS: CommitOptions = { dir: DIR, mirrorFile: MIRROR };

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

function topItems(fs: FakeStoreFs): string[] {
  const gens = fs
    .names(DIR)
    .map((n) => GENERATION_PATTERN.exec(n))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => Number(m[1]));
  const top = Math.max(0, ...gens);
  if (top === 0) {
    return [];
  }
  return (JSON.parse(fs.read(`${DIR}/policy-store.${String(top).padStart(10, '0')}.json`)) as { items: string[] }).items;
}

function runSeed(seed: number): { acked: number; crashes: number; busy: number } {
  const rng = mulberry32(seed);
  const clock = { ms: 10_000_000 };
  const fs = new FakeStoreFs(() => clock.ms, 'posix');
  const writers: FakeEnv[] = Array.from({ length: 2 + Math.floor(rng() * 4) }, (_, i) => fakeEnv(`w${i}-`, clock));
  const acked = new Set<string>();
  let depth = 0;
  let crashes = 0;
  let busy = 0;
  let counter = 0;
  let quiet = false;

  const checkTop = (when: string): void => {
    const top = new Set(topItems(fs));
    for (const t of acked) if (!top.has(t)) {
      throw new Error(`seed ${seed}: acknowledged ${t} is missing from the highest generation (${when}); top = ${[...top].join(',')}`);
    }
  };

  const write = (env: FakeEnv, token: string): void => {
    try {
      commitGeneration(fs, env, OPTS, (cur) => {
        if (cur.state === 'damaged') {
          throw new Error(`seed ${seed}: the loader found a damaged store: ${cur.message}`);
        }
        const items = cur.state === 'ok' ? (cur.record.items as string[]) : [];
        if (items.includes(token)) {
          return { abort: 'already' };
        }
        const n = items.length + 1;
        return { write: { version: n, highestSeen: n, items: [...items, token] }, result: 'new' };
      });
    } catch (e) {
      if (e instanceof StoreError && (e.code === 'store-busy' || e.code === 'store-transient')) {
        busy++;
        return;
      }
      throw e;
    }
    acked.add(token);
    const was = quiet;
    quiet = true;
    try {
      checkTop(`after ack of ${token}`);
    } finally {
      quiet = was;
    }
  };

  const action = (): void => {
    const pick = rng();
    const env = writers[Math.floor(rng() * writers.length)] as FakeEnv;
    if (pick < 0.4) {
      write(env, `t${++counter}`);
    } else if (pick < 0.6) {
      collectGarbage(fs, env, DIR);
    } else if (pick < 0.75) {
      const loaded = loadNewestGeneration(fs, env, DIR);
      if (acked.size > 0 && loaded.state !== 'ok') {
        throw new Error(`seed ${seed}: the loader answered ${loaded.state} after commits were acknowledged`);
      }
    } else if (pick < 0.85) {
      const temps = fs.names(DIR).filter((n) => n.startsWith('policy-store.tmp.'));
      const victim = temps[Math.floor(rng() * temps.length)];
      if (victim !== undefined) {
        fs.remove(`${DIR}/${victim}`);
      }
    } else if (pick < 0.95) {
      fs.fail(rng() < 0.5 ? 'link' : 'readFile', 'EBUSY', { times: 1 });
    } else {
      clock.ms += 11 * 60 * 1000;
    }
  };

  fs.onOp = () => {
    if (quiet || depth >= 3 || rng() >= 0.12) {
      return;
    }
    if (rng() < 0.02) {
      throw new SimulatedCrash('random power cut');
    }
    depth++;
    try {
      action();
    } finally {
      depth--;
    }
  };

  const steps = 8 + Math.floor(rng() * 12);
  for (let i = 0; i < steps; i++) {
    try {
      action();
    } catch (e) {
      if (!(e instanceof SimulatedCrash)) {
        throw e;
      }
      crashes++;
      fs.crash();
      quiet = true;
      try {
        const health = assessStore(loadNewestGeneration(fs, writers[0] as FakeEnv, DIR), readMirror(fs, MIRROR));
        if (health.status !== 'ok' && health.status !== 'fresh') {
          throw new Error(`seed ${seed}: after a power cut the store reads ${health.status}: ${JSON.stringify(health)}`);
        }
        checkTop('after a power cut');
      } finally {
        quiet = false;
      }
    }
  }
  quiet = true;
  checkTop('at the end');
  return { acked: acked.size, crashes, busy };
}

describe('generation store, random interleavings (seeded)', () => {
  it('no lost update: every acknowledged commit is in the highest generation, whatever the interleaving (400 seeds)', () => {
    let acked = 0;
    let crashes = 0;
    for (let seed = 1; seed <= 400; seed++) {
      const r = runSeed(seed);
      acked += r.acked;
      crashes += r.crashes;
    }
    // The run must actually exercise what it claims to: commits, power cuts.
    expect(acked).toBeGreaterThan(1000);
    expect(crashes).toBeGreaterThan(10);
  });

  it('is reproducible: the same seed gives the same run', () => {
    expect(runSeed(7)).toEqual(runSeed(7));
  });
});
