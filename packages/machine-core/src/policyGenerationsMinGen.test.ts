import { describe, expect, it } from 'vitest';
import { commitGeneration, generationName, loadNewestGeneration } from './policyGenerations.js';
import { FakeStoreFs, fakeEnv } from './storeFsFake.js';

// P3 addition to the P2 primitives: a commit can be told the lowest generation number it may publish (recovery from a rolled-back store: the mirror already
// saw a higher generation, and a recovery generation below it would be reported as rolled back again).

const DIR = '/cfg';
const clock = { ms: 10_000_000 };

describe('commitGeneration minGen', () => {
  it('publishes at least minGen, never a lower number', () => {
    const fs = new FakeStoreFs(() => clock.ms);
    const env = fakeEnv('a', clock);
    fs.seed(`${DIR}/${generationName(2)}`, JSON.stringify({ schema: 1, gen: 2, version: 1, highestSeen: 1 }));
    const r = commitGeneration(fs, env, { dir: DIR, mirrorFile: `${DIR}/policy-state.json`, minGen: 7 }, () => ({ write: { version: 2, highestSeen: 2 }, result: 'x' }));
    expect(r).toMatchObject({ status: 'committed', gen: 7 });
    expect(loadNewestGeneration(fs, env, DIR)).toMatchObject({ state: 'ok', gen: 7 });
  });

  it('without minGen the number is highest + 1 as before', () => {
    const fs = new FakeStoreFs(() => clock.ms);
    const env = fakeEnv('a', clock);
    const r = commitGeneration(fs, env, { dir: DIR, mirrorFile: `${DIR}/policy-state.json` }, () => ({ write: { version: 1, highestSeen: 1 }, result: 'x' }));
    expect(r).toMatchObject({ status: 'committed', gen: 1 });
  });
});
