import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { NetworkInterfacesShape } from '@wadeck-app/machine-core';
import { writeDiscoveryMode } from './discoveryStore.js';
import { cliRaw, provision } from './testing.js';

// `machine discovery`, text for text (B5). Every OS fact is injected: nothing here reads the real interfaces or sends a datagram.

let root: string;
let a: string;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-discotext-'));
  a = join(root, 'a');
  mkdirSync(a);
  mkdirSync(join(root, 'b'));
  await provision(root, a, join(root, 'b'), []);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const nics: NetworkInterfacesShape = {
  Ethernet: [{ address: '192.168.1.20', netmask: '255.255.255.0', family: 'IPv4', internal: false }],
  'vEthernet (nat)': [{ address: '172.22.160.1', netmask: '255.255.240.0', family: 'IPv4', internal: false }],
};
const none: NetworkInterfacesShape = {};
const run = (args: string[], extra: Record<string, unknown> = {}, interfaces = nics) => cliRaw(a, ['discovery', ...args], undefined, { discoveryEnv: { platform: 'linux', interfaces: () => interfaces, categories: async () => ({ kind: 'undetectable' }) }, ...extra } as never);
const lines = (text: string): number => text.split('\n').length - 1;
const FIREWALL = 'Linux: allow inbound UDP 47921 (ufw allow 47921/udp, or the firewalld equivalent); machine creates no firewall rule';

describe('machine discovery enable | disable', () => {
  it('enable: the result, the interfaces used and skipped, the firewall note (4 lines; the category fact goes to the log)', async () => {
    const r = await run(['enable', '--verbose']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toBe(
      '[ok] discovery is on: UDP 47921, the daemon applies it within 2 s\n' +
        'interfaces: 192.168.1.20 (Ethernet)\n' +
        'skipped: vEthernet (nat) 172.22.160.1: virtual or VPN adapter (decided by the interface name)\n' +
        `firewall: ${FIREWALL}\n`,
    );
    expect(lines(r.out)).toBeLessThanOrEqual(4);
    expect(r.err).toBe('[detail] discovery: network category not detectable on this OS: the interfaces above are information only, a hotel or office network is not recognised\n');
  });

  it('enable with no usable interface: the warning is on stderr, with what happens next', async () => {
    const r = await run(['enable'], {}, none);
    expect(r.out).toBe(`[ok] discovery is on: UDP 47921, the daemon applies it within 2 s\ninterfaces: none\nfirewall: ${FIREWALL}\n`);
    expect(r.err).toBe('[warn] no interface is usable now: discovery stays on and starts when one is up\n');
  });

  it('disable: one line, with the way back', async () => {
    const r = await run(['disable']);
    expect(r.out).toBe('[ok] discovery is off: the daemon stops answering scans within 2 s, even during `machine admin invite` (turn it on again: machine discovery enable)\n');
    expect(lines(r.out)).toBe(1);
  });
});

describe('machine discovery (view)', () => {
  it('daemon not running: the state, what was skipped, why nothing listens (3 lines)', async () => {
    writeDiscoveryMode(a, 'on');
    const r = await run([]);
    expect(r.out).toBe(
      'discovery: on, would use 192.168.1.20 (Ethernet); the daemon is not running, so nothing listens\n' +
        'skipped: vEthernet (nat) 172.22.160.1: virtual or VPN adapter (decided by the interface name)\n' +
        'daemon: not running (discovery listens only while the daemon runs: machine startup enable)\n',
    );
  });

  it('nothing active and nothing skipped: two lines', async () => {
    const r = await run([], {}, none);
    expect(r.out).toBe('discovery: auto, nothing active (machine discovery enable to force it)\ndaemon: not running (discovery listens only while the daemon runs: machine startup enable)\n');
  });

  it('the setting file is a fact of the log', async () => {
    const r = await run(['--verbose'], {}, none);
    expect(r.err).toBe(`[detail] discovery: mode auto (setting file ${a}/discovery.json, absent or auto); active: none\n`);
  });
});

describe('machine discovery scan', () => {
  const found = { name: 'desktop', host: '192.168.1.30', port: 47921, fingerprint: 'ABCD-EF01' };

  it('the machines that answered, the peers that did not, one line on the key (3 lines)', async () => {
    const r = await run(['scan'], { discoveryScan: async () => ({ candidates: [found], omitted: 0 }) });
    expect(r.out).toBe('desktop  192.168.1.30:47921  key ABCD-EF01\ndid not answer: laptop\nkeys are announced by the machines themselves, not verified\n');
  });

  it('nobody answered: cause, ONE fix, the log; the possible causes go to the log', async () => {
    const r = await run(['scan', '--verbose'], { discoveryScan: async () => ({ candidates: [], omitted: 0 }) });
    expect(r.code).toBe(1);
    expect(r.out).toBe('');
    expect(r.err).toMatch(/^\[detail\] discovery scan: possible causes: .*UDP 47921 is blocked by a firewall.*\n\[fail\] no machine answered the scan of the LAN \(3 s\); enrolled peers not heard: laptop\nFix: run `machine admin invite` \(or `machine discovery enable`\) on the other machine, with its daemon running, then scan again; still nothing: allow UDP 47921 in its firewall\nDetails: .+\n$/);
  });
});
