import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startMachineDaemon } from './daemonEntry.js';
import { initMachine } from './identity.js';
import { makeStoreFixture, type StoreFixture } from './policyStoreFixture.js';

// carriers.md WP-6 wiring: the daemon holds documents for others ONLY when asked (`carry` option); the default-on switch is a later package, so nothing here
// changes what a normal `machine daemon` does.

let dirs: string[];
let logs: string[];
beforeEach(() => {
  dirs = [];
  logs = [];
});
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const start = (dir: string, carry?: object) => startMachineDaemon(dir, { port: 0, peerPort: 0, peerHost: '127.0.0.1', version: 'x', log: (l) => logs.push(l), ...(carry ? { carry } : {}) });

describe('daemon carry wiring', () => {
  it('without the option: nothing is loaded, said or written', async () => {
    const fx: StoreFixture = makeStoreFixture('machine-carry-daemon-');
    dirs.push(fx.dir);
    const daemon = await start(fx.dir);
    await daemon.stop();
    expect(logs.filter((l) => /carry/i.test(l))).toEqual([]);
    expect(existsSync(join(fx.dir, 'carry.json'))).toBe(false);
  });

  it('with the option on an enrolled machine: starts, says it holds documents for others, writes nothing while nothing is held', async () => {
    const fx = makeStoreFixture('machine-carry-daemon-');
    dirs.push(fx.dir);
    const daemon = await start(fx.dir, {});
    await daemon.stop();
    expect(logs.filter((l) => /^\[warn\].*carry/.test(l))).toEqual([]);
    expect(logs.join('\n')).toMatch(/carry: this machine keeps documents for other machines/);
    // WP-10: the machine now calls its peers (no longer "only receives").
    expect(logs.join('\n')).toMatch(/hands them over when a peer comes back/);
    expect(logs.join('\n')).not.toMatch(/does not call other machines yet/);
    expect(existsSync(join(fx.dir, 'carry.json'))).toBe(false);
  });

  it('with the option but no admin key: a [warn] with the fix, the daemon still starts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'machine-carry-daemon-'));
    dirs.push(dir);
    initMachine(dir, 'desktop');
    const daemon = await start(dir, {});
    await daemon.stop();
    expect(logs.find((l) => /^\[warn\].*carry/.test(l))).toMatch(/machine join/);
  });

  it('with the option and a damaged carry.json: moved to carry.json.bad and said, the daemon starts', async () => {
    const fx = makeStoreFixture('machine-carry-daemon-');
    dirs.push(fx.dir);
    const { writeFileSync } = await import('node:fs');
    writeFileSync(join(fx.dir, 'carry.json'), '{ half');
    const daemon = await start(fx.dir, {});
    await daemon.stop();
    expect(existsSync(join(fx.dir, 'carry.json.bad'))).toBe(true);
    expect(logs.find((l) => /^\[warn\].*carry\.json\.bad/.test(l))).toBeDefined();
  });
});
