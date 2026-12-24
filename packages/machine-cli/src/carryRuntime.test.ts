import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Json } from '@wadeck-app/machine-core';
import { carryContactFile, readCarryContact } from './carryContact.js';
import { carrySettingsFile } from './carrySettings.js';
import { createCarryRuntime, interfaceSignature, type CarryRuntimeOptions } from './carryRuntime.js';
import { makeStoreFixture } from './policyStoreFixture.js';

// carriers.md WP-10 wiring (daemon side): the scheduler, the round client, the local switches, the contact memory and the enrolment watch, with fake timers and a
// fake connection (nothing dials a network).

const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';

let dirs: string[];
beforeEach(() => {
  dirs = [];
});
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

interface FakeTimer {
  set(fn: () => void, ms: number): number;
  clear(h: unknown): void;
  fire(ms: number): void;
  count(): number;
  now(): number;
}
function fakeTimer(): FakeTimer {
  const timers = new Map<number, { at: number; fn: () => void }>();
  let next = 1;
  let t = 1_800_000_000_000;
  return {
    now: () => t,
    set: (fn, ms) => {
      timers.set(next, { at: t + ms, fn });
      return next++;
    },
    clear: (h) => void timers.delete(h as number),
    fire: (ms) => {
      t += ms;
      for (const [id, x] of [...timers].sort((a, b) => a[1].at - b[1].at)) {
        if (x.at <= t) {
          timers.delete(id);
          x.fn();
        }
      }
    },
    count: () => timers.size,
  };
}

function setup(over: { peers?: string[]; enrolled?: boolean; connectFails?: boolean } = {}) {
  const fx = makeStoreFixture('machine-carry-runtime-');
  dirs.push(fx.dir);
  const logs: string[] = [];
  const audit: Array<Record<string, Json>> = [];
  const connects: string[] = [];
  const timer = fakeTimer();
  const peers = over.peers ?? [P1, P2];
  const enrolled = { value: over.enrolled ?? true };
  const options: CarryRuntimeOptions = {
    configDir: fx.dir,
    self: { uuid: fx.uuid, name: 'me', createdAt: '', identity: { publicKey: 'x', privateKeyPkcs8: new Uint8Array(0) } } as never,
    now: () => Math.floor(Date.now() / 1000),
    nowMs: () => timer.now(),
    log: (l) => void logs.push(l),
    audit: (e) => void audit.push(e),
    network: () => ({
      directory: {
        machines: () => peers.map((uuid) => ({ uuid, name: `n-${uuid.slice(0, 2)}` })) as never,
        find: (uuid: string) => (peers.includes(uuid) ? { peerId: uuid, name: `n-${uuid.slice(0, 2)}`, identityPublicKey: 'k', pairSecret: Buffer.alloc(32) } : undefined),
      },
      revocations: [],
    }),
    adminPublicKey: () => (enrolled.value ? fx.adminPublicKey : undefined),
    revocation: { state: () => ({ digest: '0'.repeat(64), version: 0, lists: [] }), install: () => ({ changed: false }), seen: () => undefined },
    applyDocument: () => ({ status: 'not-enrolled' }),
    handled: { add: () => undefined, flush: () => undefined },
    timer,
    connect: async (peer) => {
      connects.push(peer.peerId);
      throw new Error(over.connectFails === false ? 'no' : 'cannot connect in a test');
    },
    interfaces: () => 'wifi',
  };
  return { fx, logs, audit, connects, timer, enrolled, options };
}

describe('createCarryRuntime', () => {
  it('opens the store, says what it does, dials every trusted peer once at start and nothing else, with no periodic job', async () => {
    const w = setup();
    const rt = createCarryRuntime(w.options);
    expect(rt.deps()).toBeDefined();
    expect(w.logs.join('\n')).toMatch(/carry: this machine keeps documents for other machines/);
    expect(w.logs.join('\n')).not.toMatch(/does not call other machines yet/);
    rt.start();
    await rt.idle();
    expect(w.connects.sort()).toEqual([P1, P2]);
    w.timer.fire(60_000);
    await rt.idle();
    expect(w.connects).toHaveLength(2);
    rt.stop();
  });

  it('stays off, with the [warn] of the store, until the machine is enrolled, then opens by itself (no restart)', async () => {
    const w = setup({ enrolled: false });
    const rt = createCarryRuntime(w.options);
    expect(rt.deps()).toBeUndefined();
    expect(w.logs.filter((l) => /^\[warn\].*carry/.test(l))).toHaveLength(1);
    rt.start();
    await rt.idle();
    expect(w.connects).toEqual([]);
    w.enrolled.value = true;
    w.timer.fire(30_000);
    await rt.idle();
    expect(rt.deps()).toBeDefined();
    expect(w.logs.join('\n')).toMatch(/enrolled: this machine now keeps documents/);
    expect(w.connects.sort()).toEqual([P1, P2]);
    rt.stop();
  });

  it('while not enrolled the watch stays quiet (one warning only)', async () => {
    const w = setup({ enrolled: false });
    const rt = createCarryRuntime(w.options);
    rt.start();
    for (let i = 0; i < 5; i++) w.timer.fire(30_000);
    expect(w.logs.filter((l) => /^\[warn\].*carry/.test(l))).toHaveLength(1);
    rt.stop();
  });

  it('the hold switch follows carry-settings.json at every use; a damaged file holds nothing and says why once', async () => {
    const w = setup();
    const rt = createCarryRuntime(w.options);
    const hold = (): ReturnType<NonNullable<NonNullable<ReturnType<typeof rt.deps>>['hold']>> => (rt.deps()?.hold as () => never)();
    expect(hold()).toEqual({ hold: true });
    writeFileSync(carrySettingsFile(w.fx.dir), JSON.stringify({ v: 1, hold: false, exclude: [] }));
    expect(hold()).toMatchObject({ hold: false, fix: expect.stringMatching(/machine carry on/) });
    writeFileSync(carrySettingsFile(w.fx.dir), '{ nope');
    expect(hold()).toMatchObject({ hold: false, fix: expect.stringMatching(/machine carry --reset/) });
    hold();
    expect(w.logs.filter((l) => /^\[warn\].*carry-settings\.json/.test(l))).toHaveLength(1);
    rt.stop();
  });

  it('a document stored for a peer dials that peer once, at once', async () => {
    const w = setup({ peers: [P1] });
    const rt = createCarryRuntime(w.options);
    rt.start();
    await rt.idle();
    w.connects.length = 0;
    w.timer.fire(31_000);
    rt.deps()?.onStored?.(P1);
    await rt.idle();
    expect(w.connects).toEqual([P1]);
    rt.stop();
  });

  it('a peer that left the directory (revoked) is never dialed', async () => {
    const w = setup({ peers: [P1] });
    const rt = createCarryRuntime(w.options);
    rt.start();
    await rt.idle();
    w.connects.length = 0;
    w.timer.fire(31_000);
    rt.deps()?.onStored?.(P2);
    await rt.idle();
    expect(w.connects).toEqual([]);
    rt.stop();
  });

  it('start barrier: runs wait for the first round only when a known peer was reachable last time', async () => {
    const none = setup({ peers: [P1] });
    const a = createCarryRuntime(none.options);
    a.start();
    let open = false;
    void a.barrier().then(() => (open = true));
    await new Promise<void>((r) => setImmediate(r));
    expect(open).toBe(true);
    a.stop();

    const known = setup({ peers: [P1] });
    writeFileSync(carryContactFile(known.fx.dir), JSON.stringify({ v: 1, reached: { [P1]: 1_700_000_000_000 } }));
    const b = createCarryRuntime(known.options);
    let opened = false;
    void b.barrier().then(() => (opened = true));
    await new Promise<void>((r) => setImmediate(r));
    // not started yet: the gate must not be open before start() decided
    expect(opened).toBe(false);
    b.start();
    await b.idle();
    await new Promise<void>((r) => setImmediate(r));
    expect(opened).toBe(true);
    b.stop();
  });

  it('remembers that a peer answered (for the barrier of the next start) and a damaged contact file is a warning, not a stop', async () => {
    const w = setup({ peers: [P1] });
    w.options.connect = async (peer) => {
      w.connects.push(peer.peerId);
      return { peerPublicKey: 'x', peerId: peer.peerId, send: () => undefined, next: async () => ({ type: 'hello', revocationDigest: '0'.repeat(64), revocationVersion: 0, revocationsFollow: false }), close: () => undefined };
    };
    const rt = createCarryRuntime(w.options);
    rt.start();
    await rt.idle();
    expect(Object.keys(readCarryContact(w.fx.dir, () => undefined).reached)).toEqual([P1]);
    rt.stop();

    const bad = setup({ peers: [P1] });
    writeFileSync(carryContactFile(bad.fx.dir), '{ nope');
    const rt2 = createCarryRuntime(bad.options);
    rt2.start();
    await rt2.idle();
    expect(bad.logs.find((l) => /^\[warn\].*carry-contact\.json/.test(l))).toMatch(/delete/);
    rt2.stop();
    expect(readFileSync(carryContactFile(bad.fx.dir), 'utf8')).toBeDefined();
  });

  it('a change of the network interfaces dials again (after the 30 s local check)', async () => {
    const w = setup({ peers: [P1] });
    let sig = 'wifi';
    w.options.interfaces = () => sig;
    const rt = createCarryRuntime(w.options);
    rt.start();
    await rt.idle();
    w.connects.length = 0;
    sig = 'ethernet';
    w.timer.fire(31_000);
    await rt.idle();
    expect(w.connects).toEqual([P1]);
    rt.stop();
  });
});

describe('interfaceSignature', () => {
  it('is the same for the same external addresses whatever the order, ignores loopback, and changes with an address', () => {
    const a = { eth0: [{ address: '10.0.0.2', family: 'IPv4', internal: false }], lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }] };
    const b = { lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }], eth0: [{ address: '10.0.0.2', family: 'IPv4', internal: false }] };
    const c = { eth0: [{ address: '10.0.0.9', family: 'IPv4', internal: false }] };
    expect(interfaceSignature(a as never)).toBe(interfaceSignature(b as never));
    expect(interfaceSignature(a as never)).not.toBe(interfaceSignature(c as never));
  });
});
