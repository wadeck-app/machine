import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { batchAllowFix, type DistributePrediction, type PolicyBody } from '@wadeck-app/machine-core';
import { acceptAllowView, packAllowView } from './allowCache.js';
import { precheckOnDisk, refusalOf } from './distributePrecheck.js';
import { readMachine } from './identity.js';
import { policyRecordFile } from './policyRecord.js';
import { ok, provision } from './testing.js';

// MACH-346: what the pre-check of `machine distribute` judges a machine on, and the text of its warning.

describe('refusalOf', () => {
  const fix = batchAllowFix('laptop');
  const predicted: DistributePrediction = { refused: [{ name: 'laptop', cause: `"task claim" is not allowed for this peer; the admin signs it. Fix: ${fix}`, fix, checked: { version: 4, issuedAt: 0 } }], unknown: [] };

  it('prints the fix once in the whole warning, message and fix together', () => {
    const r = refusalOf(predicted, 'task claim', 'task');
    expect(`${r?.message}\nFix: ${r?.fix}`.split(fix)).toHaveLength(2);
    expect(`${r?.message}\nFix: ${r?.fix}`.split('Fix:')).toHaveLength(2);
  });

  it('names the policy version and date each machine was judged on', () => {
    expect(refusalOf(predicted, 'task claim', 'task')?.message).toContain('(checked against its policy version 4, signed 1970-01-01T00:00:00.000Z, as laptop last sent it)');
    const here: DistributePrediction = { refused: [{ name: 'laptop', cause: 'no', checked: { version: 5, issuedAt: 0, signedHere: true } }], unknown: [] };
    expect(refusalOf(here, 'task claim', 'task')?.message).toContain('(checked against its policy version 5, signed 1970-01-01T00:00:00.000Z, the copy signed here and acknowledged by laptop)');
  });
});

describe('precheckOnDisk', () => {
  let root: string;
  let a: string;
  let b: string;
  let passphrase: string;
  let laptop: string;

  const record = (): PolicyBody => (JSON.parse(readFileSync(policyRecordFile(a, laptop), 'utf8')) as { body: PolicyBody }).body;
  /** `laptop` sends its allow list to `desktop`. */
  const sends = (version: number, command: string): void => {
    acceptAllowView(a, laptop, packAllowView({ ...record(), version, baseVersion: version - 1, defaults: [{ shell: 'sh', command }], peers: {} }));
  };

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'machine-precheck-'));
    a = join(root, 'a');
    b = join(root, 'b');
    mkdirSync(a);
    mkdirSync(b);
    passphrase = await provision(root, a, b, [{ shell: 'sh', command: 'ls' }]);
    laptop = readMachine(b).uuid;
    // version 2, signed on desktop and acknowledged by laptop, adds `uptime`
    writeFileSync(join(root, 'draft2.json'), JSON.stringify({ v: 1, target: laptop, version: 2, baseVersion: 1, defaults: [{ shell: 'sh', command: 'ls' }, { shell: 'sh', command: 'uptime' }], peers: {} }));
    await ok(a, ['admin', 'sign-policy', join(root, 'draft2.json'), '--no-distribute', '--out', join(root, 'policy-2.json')], async () => passphrase);
    const { recordInstalled } = await import('./policyRecord.js');
    recordInstalled(a, JSON.parse(readFileSync(join(root, 'policy-2.json'), 'utf8')));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('a list sent before the newest acknowledged signature here does not refuse what that signature allows', () => {
    sends(1, 'ls');
    expect(precheckOnDisk(a, 'uptime').refused).toEqual([]);
  });

  it('a command neither allows is refused on the newest of the two, and says which', () => {
    sends(1, 'ls');
    expect(precheckOnDisk(a, 'reboot').refused).toMatchObject([{ name: 'laptop', checked: { version: 2, signedHere: true } }]);
  });

  it('a list sent at the same or a later version than the copy signed here wins', () => {
    sends(3, 'ls');
    const refused = precheckOnDisk(a, 'uptime').refused;
    expect(refused).toMatchObject([{ name: 'laptop', checked: { version: 3 } }]);
    expect(refused[0]?.checked?.signedHere).toBeUndefined();
  });

  it('a copy signed here that cannot be read is named in the cause, the list sent still decides', () => {
    sends(1, 'ls');
    writeFileSync(policyRecordFile(a, laptop), 'not json');
    const refused = precheckOnDisk(a, 'uptime').refused;
    expect(refused).toMatchObject([{ name: 'laptop', checked: { version: 1 } }]);
    expect(refused[0]?.cause).toContain(policyRecordFile(a, laptop));
  });
});
