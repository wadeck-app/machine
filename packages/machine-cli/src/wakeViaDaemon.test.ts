import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LocalInterface } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeCommands } from './commands.js';
import { startMachineDaemon } from './daemonEntry.js';
import type { InboxTimer } from './inboxLoop.js';
import { logSettingsFile } from './log/logSettings.js';
import { cli, provision } from './testing.js';
import type { WakeSender } from './wakeSender.js';

// MACH-250: the Wake button of the Requests page. The daemon never wakes by itself; it wakes ONE peer when the person clicks (the same wake as `machine wake <machine>`).
// Nothing is sent to a network: the sender is a fake, and the "LAN" is a fake interface that shares the subnet of the peer at 127.0.0.1.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const idleTimer: InboxTimer = { set: () => 0, clear: () => undefined };
const FAKE_LAN: LocalInterface = { name: 'lo-test', address: '127.0.0.2', netmask: '255.255.255.0', internal: false };

let root: string;
let a: string;
let b: string;
const stoppers: Array<() => Promise<void>> = [];

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-wake-daemon-'));
  a = join(root, 'a');
  b = join(root, 'b');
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

describe('wakePeer (daemon command behind the Wake button)', () => {
  it('refuses an unknown machine and a payload of the wrong shape, with the cause', async () => {
    const commands = makeCommands(a, 'e2e');
    expect(await commands.wakePeer({ peer: 'nas' })).toMatchObject({ ok: false, reason: 'unknown-peer' });
    expect(await commands.wakePeer({})).toMatchObject({ ok: false, reason: 'bad-payload' });
    expect(await commands.wakePeer(undefined)).toMatchObject({ ok: false, reason: 'bad-payload' });
  });

  it('a machine with no wake setup is a refusal that names the fix, nothing is sent', async () => {
    const world = fakeWake(false);
    const r = await makeCommands(a, 'e2e', undefined, undefined, undefined, { wake: world.wake }).wakePeer({ peer: 'laptop' });
    expect(r).toMatchObject({ ok: false, reason: 'no-wake-setup' });
    if (!r.ok) {
      expect(r.message).toMatch(/machine peer connect laptop --wake-mac/);
    }
    expect(world.packets).toEqual([]);
  });

  it('a machine that already answers is not sent any packet', async () => {
    const daemon = await startMachineDaemon(b, { port: 0, version: 'e2e', peerPort: 0, peerHost: '127.0.0.1', inbox: { timer: idleTimer }, log: () => undefined });
    stoppers.push(daemon.stop);
    await cli(a, ['peer', 'connect', 'laptop', '--address', `127.0.0.1:${daemon.peerPort}`, '--wake-mac', 'aa:bb:cc:dd:ee:01']);
    const world = fakeWake(true);
    const r = await makeCommands(a, 'e2e', undefined, undefined, undefined, { wake: world.wake, allowLoopbackPeers: true }).wakePeer({ peer: 'laptop' });
    expect(r).toMatchObject({ ok: true, woke: false });
    expect(world.packets).toEqual([]);
  });

  it('a machine that does not answer the packets is a failure whose cause says a wake was tried (the proof that it is asleep or off)', async () => {
    await cli(a, ['peer', 'connect', 'laptop', '--address', '127.0.0.1:1', '--wake-mac', 'aa:bb:cc:dd:ee:01']);
    const world = fakeWake(false);
    const r = await makeCommands(a, 'e2e', undefined, undefined, undefined, { wake: world.wake, allowLoopbackPeers: true }).wakePeer({ peer: 'laptop' });
    expect(r).toMatchObject({ ok: false, reason: 'no-answer' });
    if (!r.ok) {
      expect(r.message).toMatch(/magic packet|Wake-on-LAN/i);
    }
    expect(world.packets.length).toBeGreaterThan(0);
  });
});

// MACH-260: the page asks before it signs a policy read, with `ifConfigured`: only a machine with a usable wake setup that is not left aside is touched.
describe('wakePeer ifConfigured (before the page signs, MACH-260)', () => {
  const ask = (world: ReturnType<typeof fakeWake>, refreshed: string[] = []) =>
    makeCommands(a, 'e2e', undefined, undefined, { ask: () => ({ machines: [], intervalSeconds: 30 }), settled: async () => undefined, stop: () => undefined, refreshPeer: async (uuid: string) => (refreshed.push(uuid), true) }, { wake: world.wake, allowLoopbackPeers: true }).wakePeer({ peer: 'laptop', ifConfigured: true });

  it('no wake setup: nothing to do, not a failure, the machine is not contacted', async () => {
    const world = fakeWake(false);
    const refreshed: string[] = [];
    expect(await ask(world, refreshed)).toMatchObject({ ok: true, woke: false, skipped: true });
    expect(world.packets).toEqual([]);
    expect(refreshed).toEqual([]);
  });

  it('left aside (log-settings.json): nothing is sent and the machine is not contacted', async () => {
    await cli(a, ['peer', 'connect', 'laptop', '--address', '127.0.0.1:1', '--wake-mac', 'aa:bb:cc:dd:ee:01']);
    writeFileSync(logSettingsFile(a), JSON.stringify({ v: 1, leftAside: ['laptop'] }));
    const world = fakeWake(false);
    const refreshed: string[] = [];
    expect(await ask(world, refreshed)).toMatchObject({ ok: true, skipped: true });
    expect(world.packets).toEqual([]);
    expect(refreshed).toEqual([]);
  });

  it('configured and asleep: the wake is tried, and no answer is a failure with the cause', async () => {
    await cli(a, ['peer', 'connect', 'laptop', '--address', '127.0.0.1:1', '--wake-mac', 'aa:bb:cc:dd:ee:01']);
    const world = fakeWake(false);
    expect(await ask(world)).toMatchObject({ ok: false, reason: 'no-answer' });
    expect(world.packets.length).toBeGreaterThan(0);
  });
});

// MACH-258: after a wake that worked, the daemon knows the machine answers: its reachability is re-probed at once (the page and `machine list` read it).
describe('wakePeer marks the woken machine reachable (MACH-258)', () => {
  const fakeProbe = () => {
    const refreshed: string[] = [];
    return { refreshed, probe: { ask: () => ({ machines: [], intervalSeconds: 30 }), settled: async () => undefined, stop: () => undefined, refreshPeer: async (uuid: string) => (refreshed.push(uuid), true) } };
  };

  it('a wake that worked re-probes that machine (and no other)', async () => {
    const daemon = await startMachineDaemon(b, { port: 0, version: 'e2e', peerPort: 0, peerHost: '127.0.0.1', inbox: { timer: idleTimer }, log: () => undefined });
    stoppers.push(daemon.stop);
    await cli(a, ['peer', 'connect', 'laptop', '--address', `127.0.0.1:${daemon.peerPort}`, '--wake-mac', 'aa:bb:cc:dd:ee:01']);
    const { refreshed, probe } = fakeProbe();
    const r = await makeCommands(a, 'e2e', undefined, undefined, probe, { wake: fakeWake(true).wake, allowLoopbackPeers: true }).wakePeer({ peer: 'laptop' });
    expect(r).toMatchObject({ ok: true });
    expect(refreshed).toEqual([r.ok ? r.peer.uuid : 'never']);
  });

  it('a wake that failed re-probes nothing', async () => {
    await cli(a, ['peer', 'connect', 'laptop', '--address', '127.0.0.1:1', '--wake-mac', 'aa:bb:cc:dd:ee:01']);
    const { refreshed, probe } = fakeProbe();
    const r = await makeCommands(a, 'e2e', undefined, undefined, probe, { wake: fakeWake(false).wake, allowLoopbackPeers: true }).wakePeer({ peer: 'laptop' });
    expect(r.ok).toBe(false);
    expect(refreshed).toEqual([]);
  });
});
