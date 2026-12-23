import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LocalInterface, SignedDocument, WakeMethod } from '@wadeck-app/machine-core';
import { startMachineDaemon, type RunningDaemon } from './daemonEntry.js';
import { startFakeRelay, type FakeRelay } from './fakeRelay.js';
import { recordPeerMode } from './peerModes.js';
import { readMachine } from './identity.js';
import type { InboxTimer } from './inboxLoop.js';
import { cli, fakeTiming, ok } from './testing.js';
import type { WakeSender } from './wakeSender.js';

// MACH-155: a signed document handed to a SLEEPING target wakes it first (same rules and flags as `machine run`), then goes over the direct channel; when the wake
// does not work it is left at the relay and the line says so. Real daemon on loopback, a fake sender (no packet leaves), a fake clock: nothing touches a network.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const MACHINE_CODE = '12345678';
const SECOND_CODE = '22223333';
const ADMIN_CODE = '87654321';
const yes = async () => 'y';
const idleTimer: InboxTimer = { set: () => 0, clear: () => undefined };
const FAKE_LAN: LocalInterface = { name: 'lo-test', address: '127.0.0.2', netmask: '255.255.255.0', internal: false };

let root: string;
let a: string;
let b: string;
let relay: FakeRelay;
let passphrase: string;
const stoppers: Array<() => Promise<void>> = [];

const inboxPolicies = () => relay.inbox(readMachine(b).uuid).filter((d) => (d.document as unknown as SignedDocument).body.kind === 'policy');

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-delivery-wake-'));
  a = join(root, 'a');
  b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
  relay = await startFakeRelay({ code: MACHINE_CODE, moreCodes: [SECOND_CODE], adminCode: ADMIN_CODE });
  await ok(a, ['init', '--name', 'desktop']);
  const init = await ok(a, ['admin', 'init', '--generate']);
  passphrase = /passphrase[^\n]*\n\s*([A-Z0-9 -]{20,})/i.exec(init.err)?.[1]?.trim() ?? '';
  await ok(a, ['admin', 'login', ADMIN_CODE, '--full-access', '--relay', relay.url]);
  const first = await cli(a, ['join', MACHINE_CODE, '--relay', relay.url], async () => passphrase, { timing: fakeTiming(), ask: async () => 'n' });
  expect(first.code, first.err).toBe(0);
  await ok(b, ['init', '--name', 'laptop']);
  await ok(b, ['join', SECOND_CODE, '--relay', relay.url, '--no-wait']);
  expect((await cli(a, ['admin', 'approve', '--relay', relay.url], async () => passphrase, { ask: yes })).code).toBe(0);
  expect((await cli(b, ['join', '--resume'], undefined, { timing: fakeTiming(), ask: yes })).code).toBe(0);
  // The admin machine knows laptop reported mode admin (MACH-168 (b): an unknown mode is a warning, which these tests are not about).
  recordPeerMode(a, readMachine(b).uuid, 'admin', 1);
});
afterEach(async () => {
  while (stoppers.length > 0) await stoppers.pop()?.();
  await relay.close();
  rmSync(root, { recursive: true, force: true });
});

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

async function startLaptop(peerPort: number): Promise<RunningDaemon> {
  const daemon = await startMachineDaemon(b, { port: 0, version: 'e2e', peerPort, peerHost: '127.0.0.1', advertise: [], inbox: { timer: idleTimer }, log: () => undefined });
  stoppers.push(daemon.stop);
  return daemon;
}

/** The laptop sleeps (every attempt times out) until the `wakeAt`-th packet leaves; never when `wakeAt` is undefined. */
function sleepingLaptop(options: { wakeAt?: number; start?: () => Promise<unknown> }) {
  let awake = false;
  let t = 0;
  const sent: WakeMethod[] = [];
  const sender: WakeSender = {
    send: async (method, packet, routes) => {
      sent.push(method);
      if (options.wakeAt === sent.length) {
        await options.start?.();
        awake = true;
      }
      return { destinations: routes.map((r) => ({ method, to: method === 'unicast' ? (r.unicast[0] as string) : r.broadcast, from: r.localAddress, ok: true })) };
    },
  };
  const io = {
    allowLoopbackPeers: true as const,
    ask: yes,
    wake: {
      sender,
      interfaces: () => [FAKE_LAN],
      // The hedge timer (the only sleep with a signal) never fires on a fake clock: it ends when it is cancelled.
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
  return { sent, io };
}

const allow = (io: ReturnType<typeof sleepingLaptop>['io'], extra: string[] = []) => cli(a, ['admin', 'allow', 'laptop', ...extra, '--shell', SHELL, '--', 'echo woken'], async () => passphrase, io);

describe('admin allow to a sleeping target', () => {
  it('wakes it, delivers directly once it answers, one feedback line, and nothing is left in the relay inbox', async () => {
    const port = await freePort();
    await ok(a, ['peer', 'connect', 'laptop', '--address', `127.0.0.1:${port}`, '--wake-mac', 'aa:bb:cc:dd:ee:01']);
    const world = sleepingLaptop({ wakeAt: 1, start: () => startLaptop(port) });
    const r = await allow(world.io);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/^ {2}laptop +delivered$/m);
    expect(r.out).not.toMatch(/waiting|relay holds/);
    expect(r.err).toMatch(/^\[info\] "laptop" does not answer: sending Wake-on-LAN, waiting up to 90 s\n\[ok\] "laptop" answered after [\d.]+ s\n$/);
    expect(world.sent).toEqual(['broadcast']);
    expect(inboxPolicies()).toHaveLength(0);
  });

  it('--no-wake: nothing is sent, the policy is left at the relay', async () => {
    const port = await freePort();
    await ok(a, ['peer', 'connect', 'laptop', '--address', `127.0.0.1:${port}`, '--wake-mac', 'aa:bb:cc:dd:ee:01']);
    const world = sleepingLaptop({ wakeAt: 1, start: () => startLaptop(port) });
    const r = await allow(world.io, ['--no-wake']);
    expect(r.code, r.err).toBe(0);
    expect(world.sent).toEqual([]);
    expect(r.out).toMatch(/^ {2}laptop +waiting: not reachable, the relay holds it until it returns$/m);
    expect(inboxPolicies()).toHaveLength(1);
  });

  it('no wake setup for this peer: no packet, the policy is left at the relay (as before)', async () => {
    const port = await freePort();
    await ok(a, ['peer', 'connect', 'laptop', '--address', `127.0.0.1:${port}`]);
    const world = sleepingLaptop({ wakeAt: 1, start: () => startLaptop(port) });
    const r = await allow(world.io);
    expect(r.code, r.err).toBe(0);
    expect(world.sent).toEqual([]);
    expect(r.out).toMatch(/^ {2}laptop +waiting: not reachable, the relay holds it until it returns$/m);
    expect(inboxPolicies()).toHaveLength(1);
  });

  it('a wake that gets no answer: the cause is on the screen once, the policy is left at the relay, the command does not fail', async () => {
    const port = await freePort();
    await ok(a, ['peer', 'connect', 'laptop', '--address', `127.0.0.1:${port}`, '--wake-mac', 'aa:bb:cc:dd:ee:01']);
    const world = sleepingLaptop({});
    const r = await allow(world.io);
    expect(r.code, r.err).toBe(0);
    expect(world.sent.length).toBeGreaterThan(0);
    // The probe of the read wakes the machine first; its cause is part of the explicit choice (stdout), and the delivery then says its own once on stderr.
    expect(r.out).toMatch(/\[warn\] laptop cannot be reached \(no answer from "laptop" after 90 s and \d+ packets? /);
    expect((r.out + r.err).match(/no answer from "laptop" after 90 s/g)).toHaveLength(1);
    expect(r.out).toMatch(/^ {2}laptop +waiting: not reachable, the relay holds it until it returns$/m);
    expect(inboxPolicies()).toHaveLength(1);
  });

  it('--wake on a peer without a MAC says what to type, and the policy is left at the relay', async () => {
    const port = await freePort();
    await ok(a, ['peer', 'connect', 'laptop', '--address', `127.0.0.1:${port}`]);
    const world = sleepingLaptop({});
    const r = await allow(world.io, ['--wake']);
    expect(r.code, r.err).toBe(0);
    expect(world.sent).toEqual([]);
    // Said once, in the explicit choice (the read of the policy tried to reach the machine first), with the fix.
    expect(r.out).toContain('--wake needs the MAC address of "laptop", and none is configured. Fix: machine peer connect laptop --wake-mac aa:bb:cc:dd:ee:ff');
    expect(inboxPolicies()).toHaveLength(1);
  });
});
