import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LocalInterface } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startMachineDaemon } from './daemonEntry.js';
import type { InboxTimer } from './inboxLoop.js';
import { exportMachineInfo } from './network.js';
import { cli, provision } from './testing.js';
import type { WakeSender } from './wakeSender.js';
import { wakeAuditFile } from './wakeAudit.js';
import { createWakeForDelivery } from './wakeForDelivery.js';
import { DEFAULT_WAKE_RATE_PER_HOUR, readWakeDeliverySettings, WakeDeliverySettingsError, wakeDeliverySettingsFile } from './wakeForDeliverySettings.js';

// MACH-260 (daemon part, D-K5b): the daemon wakes a machine it is about to deliver to, only when this machine has a wake setup for it, at most `wakeRatePerHour` times
// per hour and per target, every attempt audited. Nothing is sent to a network: the sender is a fake, and the "LAN" is a fake interface sharing the subnet of the peer.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const idleTimer: InboxTimer = { set: () => 0, clear: () => undefined };
const FAKE_LAN: LocalInterface = { name: 'lo-test', address: '127.0.0.2', netmask: '255.255.255.0', internal: false };
const MAC = 'aa:bb:cc:dd:ee:01';

let root: string;
let a: string;
let b: string;
let nowSeconds: number;
const stoppers: Array<() => Promise<void>> = [];

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-wake-delivery-'));
  a = join(root, 'a');
  b = join(root, 'b');
  nowSeconds = 1_800_000_000;
  await provision(root, a, b, [{ shell: SHELL, command: 'echo hi' }]);
});
afterEach(async () => {
  while (stoppers.length > 0) await stoppers.pop()?.();
  rmSync(root, { recursive: true, force: true });
});

/** A fake world: packets are counted, the clock only moves when the code sleeps, and a peer that is asleep fails every attempt with a timeout. */
function fakeWake(awake: boolean) {
  let t = 0;
  const packets: string[] = [];
  const sender: WakeSender = { send: async (method, _packet, routes) => (packets.push(method), { destinations: routes.map((r) => ({ method, to: method === 'unicast' ? (r.unicast[0] as string) : r.broadcast, from: r.localAddress, ok: true })) }) };
  return {
    packets,
    wake: {
      sender,
      interfaces: () => [FAKE_LAN],
      sleep: async (ms: number, signal?: AbortSignal) => {
        if (signal !== undefined) {
          await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
          return;
        }
        t += ms;
      },
      nowMs: () => t,
      simulateFailure: () => (awake ? undefined : ('timeout' as const)),
    },
  };
}

const peerUuid = async (): Promise<{ uuid: string; name: string }> => ({ uuid: exportMachineInfo(b).uuid, name: 'laptop' });

describe('wakeDeliverySettings (the rate setting)', () => {
  it('defaults to 6 per hour when no file exists', () => {
    expect(DEFAULT_WAKE_RATE_PER_HOUR).toBe(6);
    expect(readWakeDeliverySettings(a)).toEqual({ wakeRatePerHour: 6, present: false });
  });
  it('reads wakeRatePerHour from wake-settings.json', () => {
    writeFileSync(wakeDeliverySettingsFile(a), JSON.stringify({ v: 1, wakeRatePerHour: 2 }));
    expect(readWakeDeliverySettings(a)).toEqual({ wakeRatePerHour: 2, present: true });
  });
  it.each([['not json'], [JSON.stringify({ v: 1, wakeRatePerHour: -1 })], [JSON.stringify({ v: 1, wakeRatePerHour: 1.5 })], [JSON.stringify({ v: 1, wakeRatePerHour: 'x' })], [JSON.stringify({ v: 2, wakeRatePerHour: 3 })], [JSON.stringify({ v: 1, wakeRatePerHour: 3, other: 1 })]])('a damaged file (%s) throws naming the file and the fix', (content) => {
    writeFileSync(wakeDeliverySettingsFile(a), content);
    expect(() => readWakeDeliverySettings(a)).toThrow(WakeDeliverySettingsError);
    expect(() => readWakeDeliverySettings(a)).toThrow(/wake-settings\.json.*(delete|fix)/is);
  });
});

describe('wakeForDelivery', () => {
  const make = (world: ReturnType<typeof fakeWake>, refreshed: string[] = []) =>
    createWakeForDelivery({ configDir: a, nowSeconds: () => nowSeconds, refreshPeer: async (uuid) => (refreshed.push(uuid), true), wake: world.wake, allowLoopbackPeers: true });

  it('not-configured: a peer with no wake setup is never woken, the message names the fix', async () => {
    await cli(a, ['peer', 'connect', 'laptop', '--address', '127.0.0.1:1']);
    const world = fakeWake(false);
    const r = await make(world)(await peerUuid());
    expect(r.state).toBe('not-configured');
    expect(r.message).toMatch(/machine peer connect laptop --wake-mac/);
    expect(world.packets).toEqual([]);
  });

  it('awake: a peer that answers gets no packet and no refresh', async () => {
    const daemon = await startMachineDaemon(b, { port: 0, version: 'e2e', peerPort: 0, peerHost: '127.0.0.1', inbox: { timer: idleTimer }, log: () => undefined });
    stoppers.push(daemon.stop);
    await cli(a, ['peer', 'connect', 'laptop', '--address', `127.0.0.1:${daemon.peerPort}`, '--wake-mac', MAC]);
    const world = fakeWake(true);
    const refreshed: string[] = [];
    expect((await make(world, refreshed)(await peerUuid())).state).toBe('awake');
    expect(world.packets).toEqual([]);
    expect(refreshed).toEqual([]);
  });

  it('failed: a peer that stays silent is reported with the cause, packets were sent and audited, no refresh', async () => {
    await cli(a, ['peer', 'connect', 'laptop', '--address', '127.0.0.1:1', '--wake-mac', MAC]);
    const world = fakeWake(false);
    const refreshed: string[] = [];
    const r = await make(world, refreshed)(await peerUuid());
    expect(r.state).toBe('failed');
    expect(r.message).toMatch(/Wake-on-LAN|magic packet/i);
    expect(world.packets.length).toBeGreaterThan(0);
    expect(refreshed).toEqual([]);
    const audit = readFileSync(wakeAuditFile(a), 'utf8');
    expect(audit).toMatch(/"requestedBy":"deliver"/);
    expect(audit).toMatch(/wake\.packet/);
    expect(audit).toMatch(/wake\.delivery/);
  });

  it('woken: a peer that answers after the first packet is refreshed in the daemon', async () => {
    const daemon = await startMachineDaemon(b, { port: 0, version: 'e2e', peerPort: 0, peerHost: '127.0.0.1', inbox: { timer: idleTimer }, log: () => undefined });
    stoppers.push(daemon.stop);
    await cli(a, ['peer', 'connect', 'laptop', '--address', `127.0.0.1:${daemon.peerPort}`, '--wake-mac', MAC, '--wake-hedge', '0']);
    const world = fakeWake(true);
    // The peer sleeps for the first attempt, then answers.
    let calls = 0;
    world.wake.simulateFailure = () => (calls++ === 0 ? 'timeout' : undefined);
    const refreshed: string[] = [];
    const peer = await peerUuid();
    const r = await make(world, refreshed)(peer);
    expect(r.state).toBe('woken');
    expect(world.packets.length).toBeGreaterThan(0);
    expect(refreshed).toEqual([peer.uuid]);
  });

  it('rate-limited: after wakeRatePerHour attempts in the hour, no packet is sent, the message names the setting; an hour later it wakes again', async () => {
    await cli(a, ['peer', 'connect', 'laptop', '--address', '127.0.0.1:1', '--wake-mac', MAC]);
    writeFileSync(wakeDeliverySettingsFile(a), JSON.stringify({ v: 1, wakeRatePerHour: 2 }));
    const world = fakeWake(false);
    const wake = make(world);
    const peer = await peerUuid();
    expect((await wake(peer)).state).toBe('failed');
    nowSeconds += 120;
    expect((await wake(peer)).state).toBe('failed');
    const before = world.packets.length;
    nowSeconds += 120;
    const limited = await wake(peer);
    expect(limited.state).toBe('rate-limited');
    expect(limited.message).toMatch(/wakeRatePerHour/);
    expect(limited.message).toMatch(/wake-settings\.json/);
    expect(world.packets.length).toBe(before);
    nowSeconds += 3600;
    expect((await wake(peer)).state).toBe('failed');
    expect(world.packets.length).toBeGreaterThan(before);
  });

  it('rate-limited does not hide an awake peer: the plain connection still answers', async () => {
    const daemon = await startMachineDaemon(b, { port: 0, version: 'e2e', peerPort: 0, peerHost: '127.0.0.1', inbox: { timer: idleTimer }, log: () => undefined });
    stoppers.push(daemon.stop);
    await cli(a, ['peer', 'connect', 'laptop', '--address', `127.0.0.1:${daemon.peerPort}`, '--wake-mac', MAC]);
    writeFileSync(wakeDeliverySettingsFile(a), JSON.stringify({ v: 1, wakeRatePerHour: 0 }));
    const world = fakeWake(true);
    expect((await make(world)(await peerUuid())).state).toBe('awake');
  });

  it('the limit is per target machine', async () => {
    await cli(a, ['peer', 'connect', 'laptop', '--address', '127.0.0.1:1', '--wake-mac', MAC]);
    writeFileSync(wakeDeliverySettingsFile(a), JSON.stringify({ v: 1, wakeRatePerHour: 1 }));
    const world = fakeWake(false);
    const wake = make(world);
    const peer = await peerUuid();
    expect((await wake(peer)).state).toBe('failed');
    nowSeconds += 120;
    expect((await wake(peer)).state).toBe('rate-limited');
    // Another uuid has its own budget (here: unknown to the network, so refused for another reason than the rate).
    const other = await wake({ uuid: '11111111-1111-4111-8111-111111111111', name: 'nas' });
    expect(other.state).not.toBe('rate-limited');
  });

  it('a damaged settings file is a failure that names the file, never a silent default', async () => {
    await cli(a, ['peer', 'connect', 'laptop', '--address', '127.0.0.1:1', '--wake-mac', MAC]);
    writeFileSync(wakeDeliverySettingsFile(a), 'not json');
    const world = fakeWake(false);
    const r = await make(world)(await peerUuid());
    expect(r.state).toBe('failed');
    expect(r.message).toMatch(/wake-settings\.json/);
    expect(world.packets).toEqual([]);
  });
});

// D-C18: a carrier never wakes a machine.
describe('a carrier never wakes (D-C18)', () => {
  it('no carry*.ts file imports or names the delivery wake', () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const offenders = readdirSync(dir)
      .filter((f) => /^carry.*\.ts$/.test(f) && !f.endsWith('.test.ts'))
      .filter((f) => /wakeForDelivery|createWakeForDelivery/.test(readFileSync(join(dir, f), 'utf8')));
    expect(offenders).toEqual([]);
  });
});
