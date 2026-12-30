import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Every rename onto a file for which this returns true fails with EPERM.
const fail = vi.hoisted(() => ({ when: undefined as ((to: string) => boolean) | undefined }));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    renameSync: (from: string, to: string) => {
      if (fail.when?.(to)) throw Object.assign(new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`), { code: 'EPERM' });
      actual.renameSync(from, to);
    },
  };
});

const { activePolicyState, installPolicy, loadNetwork } = await import('./network.js');
const { adminInit, signPolicyFile } = await import('./admin.js');
const { initMachine } = await import('./identity.js');
const { readPolicyForRead } = await import('./policyReadView.js');

const NOW = 1_800_000_000;
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-split-'));
});
afterEach(() => {
  fail.when = undefined;
  rmSync(dir, { recursive: true, force: true });
});

async function setup() {
  const self = initMachine(dir, 'desktop');
  const admin = adminInit(dir);
  const sign = async (version: number) => {
    const draft = join(dir, `draft${version}.json`);
    writeFileSync(draft, JSON.stringify({ v: 1, target: self.uuid, version, baseVersion: version - 1, defaults: [{ shell: 'cmd', command: `echo ${version}` }], peers: {} }));
    return (await signPolicyFile(dir, draft, { now: NOW, prompt: async () => admin.passphrase })).signed;
  };
  installPolicy(dir, await sign(1), { now: NOW });
  return { sign };
}

const stateOnDisk = () => JSON.parse(readFileSync(join(dir, 'policy-state.json'), 'utf8')) as unknown;

/** True for the second rename onto policy-state.json and every one after it: the write that records the new version. */
const secondStateWrite = () => {
  let seen = 0;
  return (to: string) => to.endsWith('policy-state.json') && ++seen > 1;
};

describe('a policy install interrupted between its two files', () => {
  it('the policy file is written but not the version: the install succeeds and warns, the new version is in force everywhere', async () => {
    const { sign } = await setup();
    const warnings: string[] = [];
    fail.when = secondStateWrite();
    const body = installPolicy(dir, await sign(2), { now: NOW, onWarning: (w) => warnings.push(w) });
    expect(body.version).toBe(2);
    expect(warnings.join('\n')).toMatch(/version 2 is in force.*policy-state\.json.*EPERM.*next install/s);
    expect(loadNetwork(dir, NOW).policy?.version).toBe(2);
    expect(activePolicyState(dir)).toMatchObject({ version: 2, highestSeen: 2 });
    expect(readPolicyForRead(dir).version).toBe(2);
    fail.when = undefined;
    installPolicy(dir, await sign(3), { now: NOW });
    expect(stateOnDisk()).toEqual({ v: 1, version: 3, highestSeen: 3 });
  });

  it('a state already split on disk (version behind the signed policy file) is read as the policy file says', async () => {
    const { sign } = await setup();
    installPolicy(dir, await sign(2), { now: NOW });
    writeFileSync(join(dir, 'policy-state.json'), JSON.stringify({ v: 1, version: 1, highestSeen: 2 }));
    expect(activePolicyState(dir)).toMatchObject({ version: 2, highestSeen: 2 });
    installPolicy(dir, await sign(3), { now: NOW });
    expect(loadNetwork(dir, NOW).policy?.version).toBe(3);
  });

  it('a policy file whose signature does not verify never moves the version', async () => {
    const { sign } = await setup();
    const signed = await sign(2);
    writeFileSync(join(dir, 'policy.json'), JSON.stringify({ ...signed, signature: 'AAAA' }));
    writeFileSync(join(dir, 'policy-state.json'), JSON.stringify({ v: 1, version: 1, highestSeen: 2 }));
    expect(activePolicyState(dir)).toMatchObject({ version: 1, highestSeen: 2 });
  });

  it('the policy file cannot be written: nothing changes, the error says which version stays in force, and the same policy installs afterwards', async () => {
    const { sign } = await setup();
    const signed = await sign(2);
    fail.when = (to) => to.endsWith('policy.json');
    expect(() => installPolicy(dir, signed, { now: NOW })).toThrow(/version 1 stays in force.*policy\.json.*EPERM/s);
    expect(stateOnDisk()).toEqual({ v: 1, version: 1, highestSeen: 1 });
    fail.when = undefined;
    installPolicy(dir, signed, { now: NOW });
    expect(loadNetwork(dir, NOW).policy?.version).toBe(2);
  });
});
