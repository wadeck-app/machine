import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generationName } from '@wadeck-app/machine-core';
import { installPolicy, loadNetwork } from './network.js';
import { existingPolicyFiles, policyFingerprint, policyFiles } from './policyMode.js';
import { admitOpToStore, issueResetToken, nodeStoreCtx, problemLine, readStoreLine, reconcileAtStart } from './policyStore.js';
import { readPolicyForRead } from './policyReadView.js';
import { NOW, block, entry, makeStoreFixture, rm, type StoreFixture } from './policyStoreFixture.js';

// Package 3: the store on the real paths (installPolicy, loadNetwork, the daemon fingerprint, the mode-switch archive, the policy-read view), on the real file system.

let fx: StoreFixture;
beforeEach(() => {
  fx = makeStoreFixture();
});
afterEach(() => rmSync(fx.dir, { recursive: true, force: true }));

const ctx = () => nodeStoreCtx(fx.dir, NOW);
const files = (): string[] => readdirSync(fx.dir).filter((n) => n.startsWith('policy')).sort();

/** A target in store mode: version 2 installed the old way, then one op admitted. */
function enter(): void {
  installPolicy(fx.dir, fx.policy(1, [entry('a'), entry('b'), entry('c')]), { now: NOW });
  installPolicy(fx.dir, fx.policy(2, [entry('a'), entry('b'), entry('c')]), { now: NOW });
  expect(admitOpToStore(ctx(), fx.op([rm('a')]))).toMatchObject({ status: 'admitted', entered: true });
}

describe('installPolicy on a target in store mode', () => {
  it('goes through the store: a new generation, no old-name file, the mirror raised, the retained op still in force', () => {
    enter();
    installPolicy(fx.dir, fx.policy(3, [entry('a'), entry('b'), entry('c'), entry('d')]), { now: NOW });
    expect(files()).toEqual(['policy-state.json', generationName(1), generationName(2)]);
    expect(JSON.parse(readFileSync(join(fx.dir, 'policy-state.json'), 'utf8'))).toMatchObject({ version: 3, highestSeen: 3, gen: 2 });
    const net = loadNetwork(fx.dir, NOW);
    expect(net.problems).toEqual([]);
    expect(net.policy?.version).toBe(3);
    expect(net.policy?.defaults.map((e) => e.command)).toEqual(['b', 'c', 'd']);
  });

  it('a refused policy throws the usual message and writes nothing', () => {
    enter();
    expect(() => installPolicy(fx.dir, fx.policy(2, [entry('z')], { baseVersion: 1 }), { now: NOW })).toThrow(/policy refused/);
    expect(files()).toEqual(['policy-state.json', generationName(1)]);
  });

  it('a mirror that cannot be written is a warning handed to the caller, the install stands', () => {
    enter();
    const warnings: string[] = [];
    // The mirror is a directory: the write fails at the rename.
    rmSync(join(fx.dir, 'policy-state.json'));
    writeFileSync(join(fx.dir, 'policy-state.json'), '{ corrupt');
    installPolicy(fx.dir, fx.policy(3, [entry('a'), entry('b'), entry('c')]), { now: NOW, onWarning: (w) => warnings.push(w) });
    expect(warnings.join(' ')).toMatch(/policy-state\.json/);
    expect(files()).toContain(generationName(2));
  });
});

describe('installPolicy on the old layout refuses a reset', () => {
  it('a policy with resets on a target that never had a store is reset-not-needed', () => {
    expect(() => installPolicy(fx.dir, fx.policy(1, [entry('a')], { resets: 'A'.repeat(22) }), { now: NOW })).toThrow(/policy refused \(reset-not-needed\)/);
    expect(files()).toEqual([]);
  });
});

describe('loadNetwork on the store', () => {
  it('folds the retained restriction: the removed entry is gone and a block is in the deny list', () => {
    enter();
    admitOpToStore(ctx(), fx.op([block('reboot')]));
    const net = loadNetwork(fx.dir, NOW);
    expect(net.problems).toEqual([]);
    expect(net.policy?.defaults.map((e) => e.command)).toEqual(['b', 'c']);
    expect(net.policy?.deny?.map((e) => e.command)).toEqual(['reboot']);
  });

  it('a damaged newest generation: no policy, one [fail] problem naming the file and the reset', () => {
    enter();
    writeFileSync(join(fx.dir, generationName(1)), '{ torn');
    const net = loadNetwork(fx.dir, NOW);
    expect(net.policy).toBeUndefined();
    expect(net.problems).toHaveLength(1);
    expect(net.problems[0]).toMatch(/^\[fail\] .*policy-store\.0000000001\.json.*reset/);
  });

  it('a deleted top generation is store-rolled-back and says the restrictions are not in force', () => {
    enter();
    admitOpToStore(ctx(), fx.op([rm('b')]));
    rmSync(join(fx.dir, generationName(2)));
    const net = loadNetwork(fx.dir, NOW);
    expect(net.policy).toBeUndefined();
    expect(net.problems[0]).toMatch(/^\[fail\] .*NOT in force/);
  });

  it('every generation deleted: store-missing with the whole-policy fix', () => {
    enter();
    rmSync(join(fx.dir, generationName(1)));
    const net = loadNetwork(fx.dir, NOW);
    expect(net.policy).toBeUndefined();
    expect(net.problems[0]).toMatch(/^\[fail\] .*sign one whole policy on version 2/);
  });

  it('the old layout whose policy file vanished while the mirror remembers a version: a [fail] problem (it was silent)', () => {
    installPolicy(fx.dir, fx.policy(1, [entry('a')]), { now: NOW });
    rmSync(join(fx.dir, 'policy.json'));
    const net = loadNetwork(fx.dir, NOW);
    expect(net.policy).toBeUndefined();
    expect(net.problems[0]).toMatch(/^\[fail\] .*version 1/);
  });

  it('problemLine prints a failure as it is and a warning with [warn]', () => {
    expect(problemLine('[fail] x')).toBe('[fail] x');
    expect(problemLine('x')).toBe('[warn] x');
  });
});

describe('the daemon fingerprint sees a store commit (review 9 HIGH3)', () => {
  it('changes when a generation is committed, even a commit that adds no old-name file', () => {
    enter();
    const before = policyFingerprint(fx.dir);
    admitOpToStore(ctx(), fx.op([rm('b')]));
    expect(policyFingerprint(fx.dir)).not.toBe(before);
  });

  it('changes when the mirror changes', () => {
    enter();
    const before = policyFingerprint(fx.dir);
    writeFileSync(join(fx.dir, 'policy-state.json'), `${JSON.stringify({ v: 1, version: 2, highestSeen: 9, gen: 1 }, null, 2)}\n`);
    expect(policyFingerprint(fx.dir)).not.toBe(before);
  });

  it('is stable when nothing changed', () => {
    enter();
    expect(policyFingerprint(fx.dir)).toBe(policyFingerprint(fx.dir));
  });
});

describe('the mode-switch archive moves the store with the policy files, never the mirror', () => {
  it('existingPolicyFiles of the admin line lists the generations and the reset file; the local line has none', () => {
    enter();
    admitOpToStore(ctx(), fx.op([rm('b')]));
    writeFileSync(join(fx.dir, 'policy-store.reset.json'), '{}');
    writeFileSync(join(fx.dir, 'policy-store.archived-x.json'), '{}');
    const names = existingPolicyFiles(fx.dir, 'admin').map((f) => f.slice(fx.dir.length + 1));
    expect(names).toEqual([generationName(1), generationName(2), 'policy-store.reset.json']);
    expect(names).not.toContain('policy-state.json');
    expect(existingPolicyFiles(fx.dir, 'local')).toEqual([]);
    expect(policyFiles(fx.dir, 'admin').state).toBe(join(fx.dir, 'policy-state.json'));
  });
});

describe('policy-read on a store (what the daemon answers)', () => {
  it('answers the base in force and the counters', () => {
    enter();
    const answer = readPolicyForRead(fx.dir);
    expect(answer).toMatchObject({ mode: 'admin', version: 2, highestSeen: 2 });
    expect((answer as { document?: { body: { version: number } } }).document?.body.version).toBe(2);
  });

  it('a damaged store is an error naming the file and the fix, never a silent version 0', () => {
    enter();
    writeFileSync(join(fx.dir, generationName(1)), '{ torn');
    expect(() => readPolicyForRead(fx.dir)).toThrow(/policy-store\.0000000001\.json[\s\S]*reset/);
  });

  it('a deleted store says the same fix as the loader', () => {
    enter();
    rmSync(join(fx.dir, generationName(1)));
    expect(() => readPolicyForRead(fx.dir)).toThrow(/sign one whole policy on version 2/);
  });
});

describe('reset on the real file system', () => {
  it('issues a token and the reset policy brings the target back', () => {
    enter();
    writeFileSync(join(fx.dir, generationName(1)), '{ torn');
    const issued = issueResetToken(ctx());
    if (issued.state !== 'issued') {
      throw new Error('not issued');
    }
    installPolicy(fx.dir, fx.policy(3, [entry('z')], { baseVersion: issued.resetBase, resets: issued.token, version: issued.resetBase + 1 }), { now: NOW });
    expect(readStoreLine(ctx()).kind).toBe('store');
    expect(loadNetwork(fx.dir, NOW).policy?.defaults.map((e) => e.command)).toEqual(['z']);
    expect(files().some((n) => /^policy-store\.archived-/.test(n))).toBe(true);
  });
});

describe('the daemon reconciles at start', () => {
  it('takes in an old-name base installed by an older build and logs it; does nothing for the old layout', () => {
    const lines: string[] = [];
    reconcileAtStart(fx.dir, NOW, (l) => lines.push(l));
    expect(lines).toEqual([]);
    enter();
    writeFileSync(join(fx.dir, 'policy.json'), `${JSON.stringify(fx.policy(3, [entry('x')]), null, 2)}\n`);
    reconcileAtStart(fx.dir, NOW, (l) => lines.push(l));
    expect(files()).not.toContain('policy.json');
    expect(lines.join(' ')).toMatch(/reconcile/);
    expect(loadNetwork(fx.dir, NOW).policy?.version).toBe(3);
  });

  it('a damaged store: reconcile does nothing and throws nothing (the loader refuses loudly right after, with the cause)', () => {
    enter();
    writeFileSync(join(fx.dir, generationName(1)), '{ torn');
    const lines: string[] = [];
    reconcileAtStart(fx.dir, NOW, (l) => lines.push(l));
    expect(lines).toEqual([]);
  });
});
