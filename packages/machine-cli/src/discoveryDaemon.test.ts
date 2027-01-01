import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NetworkInterfacesShape } from '@wadeck-app/machine-core';
import { daemonCall } from './adminInvite.js';
import { startMachineDaemon, type RunningDaemon } from './daemonEntry.js';
import { FakeLan } from './discoveryTesting.js';
import { writeDiscoveryMode } from './discoveryStore.js';
import { cliRaw, provision } from './testing.js';

// The service inside the daemon: nothing active means no socket; an introduction window activates it; the mode file is read live; status shows the line.

let root: string;
let a: string;
let b: string;
let daemon: RunningDaemon | undefined;
let lan: FakeLan;
let passphrase: string;

const nics: NetworkInterfacesShape = { Ethernet: [{ address: '192.168.1.10', netmask: '255.255.255.0', family: 'IPv4', internal: false }] };

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-discodaemon-'));
  a = join(root, 'a');
  b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
  passphrase = await provision(root, a, b, []);
  lan = new FakeLan();
});
afterEach(async () => {
  await daemon?.stop();
  daemon = undefined;
  rmSync(root, { recursive: true, force: true });
});

const start = async () =>
  (daemon = await startMachineDaemon(a, {
    port: 0,
    peerPort: 0,
    peerHost: '127.0.0.1',
    version: 'disco-test',
    advertise: [{ host: '127.0.0.1' }],
    discovery: { socket: lan.factory('192.168.1.10'), interfaces: () => nics, platform: 'linux', categories: async () => ({ kind: 'undetectable' }), pollMs: 0 },
  }));
const status = () => daemonCall<{ ok: true; line: string; active: unknown[] }>(a, 'discoveryStatus');
const refresh = () => daemonCall<{ ok: true; line: string; active: unknown[] }>(a, 'discoveryRefresh');

describe('discovery in the daemon', () => {
  it('auto on Linux with no window: nothing active, no socket exists (byte-identical to a daemon without discovery)', async () => {
    await start();
    const s = await refresh();
    expect(s).toMatchObject({ ok: true });
    expect((s as { line: string }).line).toMatch(/^discovery: auto, nothing active/);
    expect(lan.sockets).toHaveLength(0);
  });

  it('an invite window activates it and closing the window turns it off again', async () => {
    await start();
    const invite = await cliRaw(a, ['admin', 'invite', '--no-wait']);
    expect(invite.code, invite.err).toBe(0);
    expect((await refresh() as { line: string }).line).toMatch(/introduction window/);
    expect(lan.sockets.filter((s) => s.bound)).toHaveLength(1);
    await cliRaw(a, ['admin', 'invite', '--close']);
    expect((await refresh() as { line: string }).line).toMatch(/nothing active/);
    expect(lan.sockets.every((s) => s.closed)).toBe(true);
  });

  it('the mode file is read live: on opens, off closes, even during a window', async () => {
    await start();
    writeDiscoveryMode(a, 'on');
    expect((await refresh() as { line: string }).line).toMatch(/^discovery: on, UDP 47921 on 192\.168\.1\.10 \(Ethernet\)/);
    writeDiscoveryMode(a, 'off');
    expect((await refresh() as { line: string }).line).toMatch(/^discovery: off/);
    expect(lan.sockets.every((s) => s.closed)).toBe(true);
  });

  it('stopping the daemon closes the socket', async () => {
    await start();
    writeDiscoveryMode(a, 'on');
    await refresh();
    await daemon?.stop();
    daemon = undefined;
    expect(lan.sockets.every((s) => s.closed)).toBe(true);
  });

  it('`machine status` shows the discovery line, from the daemon when it runs', async () => {
    await start();
    writeDiscoveryMode(a, 'on');
    await refresh();
    const r = await cliRaw(a, ['status', '--verbose']);
    expect(r.err).toMatch(/^\[detail\] status: discovery: on, UDP 47921 on 192\.168\.1\.10/m);
    expect(JSON.parse((await cliRaw(a, ['status', '--json'])).out)).toMatchObject({ discovery: { line: expect.stringMatching(/^discovery: on/) } });
    expect(await status()).toMatchObject({ ok: true });
  });

  it('without a daemon `machine status` still has the line, computed here, and says nothing listens', async () => {
    const r = await cliRaw(a, ['status', '--verbose'], undefined, { discoveryEnv: { platform: 'linux', interfaces: () => nics, categories: async () => ({ kind: 'undetectable' }) } } as never);
    expect(r.err).toMatch(/^\[detail\] status: discovery: auto, nothing active/m);
  });
});

describe('the invite tells about the networks that are not scanned (#399)', () => {
  const startOn = async (category: number) =>
    (daemon = await startMachineDaemon(a, {
      port: 0,
      peerPort: 0,
      peerHost: '127.0.0.1',
      version: 'disco-test',
      advertise: [{ host: '127.0.0.1' }],
      discovery: { socket: lan.factory('192.168.1.10'), interfaces: () => nics, platform: 'win32', categories: async () => ({ kind: 'known', byAlias: new Map([['Ethernet', category]]) }), pollMs: 0 },
    }));

  it('a Public network: the invite prints the note with the command to use, in the text and in --json', async () => {
    await startOn(0);
    const invite = await cliRaw(a, ['admin', 'invite', '--no-wait']);
    expect(invite.code, invite.err).toBe(0);
    expect(invite.out).toMatch(/\[warn\] public network: .*Ethernet.*machine join --via <address>/);
    await cliRaw(a, ['admin', 'invite', '--close']);
    const json = await cliRaw(a, ['admin', 'invite', '--no-wait', '--json']);
    expect(JSON.parse(json.out)).toMatchObject({ open: true, discoveryNote: expect.stringMatching(/public network/) });
  });

  it('a Private network: no note', async () => {
    await startOn(1);
    const invite = await cliRaw(a, ['admin', 'invite', '--no-wait']);
    expect(invite.code, invite.err).toBe(0);
    expect(invite.out).not.toMatch(/public network/);
  });
});

describe('revoked peers at the daemon wiring', () => {
  it('a revoked peer leaves the peers of the service (announce recipients, tag trials, hints): they come from the live directory of the daemon', async () => {
    // provision() gives `a` the admin key; its passphrase signs the revocation of "laptop".
    await start();
    writeDiscoveryMode(a, 'on');
    expect(await refresh()).toMatchObject({ ok: true, peers: 1 });
    const revoked = await cliRaw(a, ['admin', 'revoke', 'laptop'], async () => passphrase, { ask: async () => 'y' });
    expect(revoked.code, revoked.err).toBe(0);
    // The daemon caches its network for 5 s (Date.now): move the date past it. Only Date is faked, the timers and the sockets stay real.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 5500 });
    try {
      expect(await status()).toMatchObject({ ok: true, peers: 0 });
    } finally {
      vi.useRealTimers();
    }
  });
});
