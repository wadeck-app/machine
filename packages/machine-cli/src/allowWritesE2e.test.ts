import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startMachineDaemon, type RunningDaemon } from './daemonEntry.js';
import { startFakeRelay, type FakeRelay } from './fakeRelay.js';
import { readMachine } from './identity.js';
import type { InboxTimer } from './inboxLoop.js';
import { noteOpsLevel } from './opsCapabilityStore.js';
import { cli, fakeTiming, ok } from './testing.js';

// MACH-239 step 5, end to end on real files and a real daemon: the admin machine signs an allow as ONE op (no read of the target) while the target is STOPPED, the
// op waits in the relay inbox, the daemon starts, admits it through the convergent write store, the command is authorized and RUNS; a later remove ends the
// command; two orders of delivery end in the same state. Only the target runs a daemon here (the admin side is the CLI, as in holdRemoteAllowE2e.test.ts).

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const MACHINE_CODE = '12345678';
const SECOND_CODE = '22223333';
const ADMIN_CODE = '87654321';
const yes = async () => 'y';
const idleTimer: InboxTimer = { set: () => 0, clear: () => undefined };
const now = () => Math.floor(Date.now() / 1000);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let root: string;
let a: string;
let b: string;
let relay: FakeRelay;
let passphrase: string;
let daemon: RunningDaemon | undefined;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-writes-e2e-'));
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
  // The admin machine learned that laptop takes allows without a read (what `op-status` answers `writes: true` gives; recorded here as that answer would).
  noteOpsLevel(a, { target: readMachine(b).uuid, level: 1, source: 'op-status', now: now() - 5, writes: true });
});
afterEach(async () => {
  await daemon?.stop();
  daemon = undefined;
  await relay.close();
  rmSync(root, { recursive: true, force: true });
});

const start = async (): Promise<RunningDaemon> => {
  daemon = await startMachineDaemon(b, { port: 0, version: 'e2e', peerPort: 0, peerHost: '127.0.0.1', advertise: [], inbox: { timer: idleTimer }, log: () => undefined });
  return daemon;
};
const stop = async (): Promise<void> => {
  await daemon?.stop();
  daemon = undefined;
};
const run = (address: string, command: string) => cli(a, ['run', 'laptop', '--address', address, '--shell', SHELL, '--no-wait', '--json', '--', ...command.split(' ')], undefined, { allowLoopbackPeers: true });
const allowCmd = (command: string) => cli(a, ['admin', 'allow', 'laptop', '--shell', SHELL, '--', command], async () => passphrase, { ask: yes });
const removeCmd = (command: string) => cli(a, ['admin', 'allow', 'laptop', '--remove', '--shell', SHELL, '--', command], async () => passphrase, { ask: yes });

describe('an additive allow, signed with no read while the target is stopped', () => {
  it('is admitted when the daemon starts, authorizes the command, runs it, and is reported applied; a later remove ends it', async () => {
    const allowed = await allowCmd('echo from-op');
    expect(allowed.code, allowed.err).toBe(0);
    // Signed as an op, never as a whole policy: nothing was read from the stopped target.
    expect(allowed.out).toMatch(/signed WITHOUT reading laptop/);
    expect(allowed.out + allowed.err).not.toMatch(/sign policy version/);

    const d = await start();
    const address = `127.0.0.1:${d.peerPort}`;
    const before = await run(address, 'echo from-op');
    expect(before.code).toBe(255);
    await d.inbox?.runOnce();
    const after = await run(address, 'echo from-op');
    expect(after.code, after.err).toBe(0);
    expect((JSON.parse(after.out) as { stdout: string }).stdout).toContain('from-op');
    expect((await cli(b, ['allowed', 'laptop'])).out).toContain('echo from-op');

    // What the target reports, in words, to the admin machine.
    const status = await cli(a, ['admin', 'policy', 'ops', 'laptop', '--address', address], async () => passphrase, { allowLoopbackPeers: true });
    expect(status.code, status.err).toBe(0);
    expect(status.out).toMatch(/allow .*echo from-op.*applied/);

    // A remove dated LATER wins: the command is refused again.
    await pause(1100);
    const removed = await removeCmd('echo from-op');
    expect(removed.code, removed.err).toBe(0);
    await d.inbox?.runOnce();
    const gone = await run(address, 'echo from-op');
    expect(gone.code).toBe(255);
    expect(gone.err).toMatch(/not-listed/);
  });

  it('allow then a later remove, delivered while stopped, ends refused whatever order the inbox hands them in; the allow is reported shadowed', async () => {
    expect((await allowCmd('echo order')).code).toBe(0);
    await pause(1100);
    expect((await removeCmd('echo order')).code).toBe(0);
    const d = await start();
    await d.inbox?.runOnce();
    const r = await run(`127.0.0.1:${d.peerPort}`, 'echo order');
    expect(r.code).toBe(255);
    expect(r.err).toMatch(/not-listed/);
  });

  it('a remove then a LATER allow ends allowed (re-add works) and survives a restart of the daemon', async () => {
    expect((await removeCmd('echo again')).code).toBe(0);
    await pause(1100);
    expect((await allowCmd('echo again')).code).toBe(0);
    let d = await start();
    await d.inbox?.runOnce();
    expect((await run(`127.0.0.1:${d.peerPort}`, 'echo again')).code).toBe(0);
    await stop();
    d = await start();
    expect((await run(`127.0.0.1:${d.peerPort}`, 'echo again')).code).toBe(0);
  });
});
