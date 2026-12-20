import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Candidate, CategoryRead, NetworkInterfacesShape } from '@wadeck-app/machine-core';
import { discoveryFile, writeDiscoveryMode } from './discoveryStore.js';
import { cliRaw, provision } from './testing.js';

// `machine discovery [view] | enable | disable | scan` (lan-discovery.md 7). Every OS fact is injected: nothing here reads the real interfaces or sends a datagram.

let root: string;
let a: string;
let b: string;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-discocli-'));
  a = join(root, 'a');
  b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
  await provision(root, a, b, []);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const nics: NetworkInterfacesShape = {
  Ethernet: [{ address: '192.168.1.20', netmask: '255.255.255.0', family: 'IPv4', internal: false }],
  'vEthernet (nat)': [{ address: '172.22.160.1', netmask: '255.255.240.0', family: 'IPv4', internal: false }],
};
const env = (platform: NodeJS.Platform, categories: CategoryRead = { kind: 'undetectable' }) => ({ discoveryEnv: { platform, interfaces: () => nics, categories: async () => categories } });
const run = (args: string[], extra: Record<string, unknown> = {}) => cliRaw(a, ['discovery', ...args], undefined, { ...env('linux'), ...extra } as never);

describe('machine discovery enable / disable', () => {
  it('enable writes mode on, lists the interfaces used and skipped with the reason, prints the firewall note of the OS, and asks NO question', async () => {
    const ask = vi.fn(async () => 'y');
    const r = await run(['enable'], { ask });
    expect(r.code, r.err).toBe(0);
    expect(JSON.parse(readFileSync(discoveryFile(a), 'utf8'))).toEqual({ v: 1, mode: 'on' });
    expect(r.out).toMatch(/192\.168\.1\.20 \(Ethernet\)/);
    expect(r.out).toMatch(/vEthernet \(nat\).*virtual/);
    expect(r.out).toMatch(/ufw allow 47921\/udp/);
    expect(r.out).toMatch(/category: not detectable on this OS|not detectable/);
    expect(ask).not.toHaveBeenCalled();
  });
  it('the firewall note follows the platform and never promises a rule was created', async () => {
    const win = await run(['enable'], env('win32', { kind: 'known', byAlias: new Map([['Ethernet', 1]]) }));
    expect(win.out).toMatch(/node\.exe/);
    const mac = await run(['enable'], env('darwin'));
    expect(mac.out).toMatch(/incoming connections for node/);
    expect(win.out + mac.out).toMatch(/no firewall rule is created/i);
  });
  it('disable writes mode off and says that the sockets close at once', async () => {
    const r = await run(['disable']);
    expect(r.code, r.err).toBe(0);
    expect(JSON.parse(readFileSync(discoveryFile(a), 'utf8'))).toEqual({ v: 1, mode: 'off' });
    expect(r.out).toMatch(/off/);
    expect(r.out).toMatch(/machine discovery enable/);
  });
  it('--json is one document', async () => {
    const r = await run(['enable', '--json']);
    expect(JSON.parse(r.out)).toMatchObject({ mode: 'on', active: [{ name: 'Ethernet', address: '192.168.1.20' }], skipped: [{ name: 'vEthernet (nat)' }] });
  });
  it('a damaged discovery.json is a loud error naming the file and the fix, never off', async () => {
    writeFileSync(discoveryFile(a), '{nope');
    const r = await run(['']).then(() => run([]));
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/discovery\.json.*not valid JSON/);
    expect(r.err).toMatch(/machine discovery (enable|disable)/);
  });
  it('an unknown subcommand names the valid ones; a stray argument is a usage error', async () => {
    const bad = await run(['frobnicate']);
    expect(bad.code).toBe(2);
    expect(bad.err).toMatch(/view, enable, disable, scan/);
    const extra = await run(['enable', 'now']);
    expect(extra.code).toBe(2);
  });
});

describe('machine discovery (view)', () => {
  it('shows the mode, the active and skipped interfaces and the status line, and says the daemon is not running', async () => {
    writeDiscoveryMode(a, 'on');
    const r = await run([]);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/mode: on/);
    expect(r.out).toMatch(/192\.168\.1\.20 \(Ethernet\)/);
    expect(r.out).toMatch(/skipped: .*vEthernet/);
    expect(r.out).toMatch(/daemon: not running/);
  });
  it('auto on Windows with a Public network: nothing active, the Public interface named with the fix', async () => {
    const r = await run([], env('win32', { kind: 'known', byAlias: new Map([['Ethernet', 0]]) }));
    expect(r.out).toMatch(/nothing active/);
    expect(r.out).toMatch(/Ethernet.*Public.*Private/);
  });
  it('`view` is the same as the bare group', async () => {
    const bare = await run([]);
    const view = await run(['view']);
    expect(view.out).toBe(bare.out);
  });
});

describe('machine discovery scan', () => {
  const found = (c: Partial<Candidate> & { name: string }): Candidate => ({ host: '192.168.1.30', port: 47921, fingerprint: 'ABCD-EF01', ...c });
  it('lists the machines that answered and names the enrolled peers that did not', async () => {
    const r = await run(['scan'], { discoveryScan: async () => ({ candidates: [found({ name: 'desktop' })], omitted: 0 }) });
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/desktop\s+192\.168\.1\.30:47921\s+key ABCD-EF01/);
    expect(r.out).toMatch(/did not answer: laptop/);
  });
  it('--json is stable', async () => {
    const r = await run(['scan', '--json'], { discoveryScan: async () => ({ candidates: [found({ name: 'desktop' })], omitted: 2 }) });
    expect(JSON.parse(r.out)).toMatchObject({ machines: [{ name: 'desktop', host: '192.168.1.30', port: 47921, fingerprint: 'ABCD-EF01' }], omitted: 2, notAnswered: ['laptop'] });
  });
  it('nobody answered: exit 1 with the causes and the fixes', async () => {
    const r = await run(['scan'], { discoveryScan: async () => ({ candidates: [], omitted: 0 }) });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/no machine answered/);
    expect(r.err).toMatch(/machine discovery enable/);
  });
  it('sends nothing without the injected scan in tests (the default of cliRaw throws)', async () => {
    const r = await cliRaw(a, ['discovery', 'scan'], undefined, env('linux') as never);
    expect(r.code).not.toBe(0);
    expect(existsSync(discoveryFile(a))).toBe(false);
  });
});
