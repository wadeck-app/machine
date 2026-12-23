import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { signNoticeRecipients } from '@wadeck-app/machine-core';
import { readAdminPin, unlockAdminKey } from './admin.js';
import { readAllowSets } from './allowSetsStore.js';
import { startMachineDaemon } from './daemonEntry.js';
import { readMachine } from './identity.js';
import type { InboxTimer } from './inboxLoop.js';
import { installNoticeRecipients } from './noticeRecipientsStore.js';
import { loadNetwork } from './network.js';
import { cli, provision } from './testing.js';

// MACH-168: what `machine batch-allow` does when the TARGET is in policy mode `local`. Real daemon, real frames, real store; nothing of the daemon's answer is faked.
// Documents the CURRENT behavior (a set is accepted and stored, the owner can read and deny it, nobody can approve it): a gap, not a design.
// A is the admin machine "desktop", B is "laptop".

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const LOCAL_PASS = 'local passphrase for the machine';
const idleTimer: InboxTimer = { set: () => 0, clear: () => undefined };
const MANIFEST = { v: 1, name: 'local set', tool: 'task 2026.12.1', entries: [{ id: 'one', text: 'cmd one' }, { id: 'two', text: 'cmd two' }, { id: 'three', text: 'cmd three' }] };

let root: string;
let a: string;
let b: string;
let adminPass: string;
let stop: (() => Promise<void>) | undefined;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-batch-local-'));
  a = join(root, 'a');
  b = join(root, 'b');
  adminPass = await provision(root, a, b, [{ shell: SHELL, command: 'plain command' }]);
});
afterEach(async () => {
  await stop?.();
  stop = undefined;
  rmSync(root, { recursive: true, force: true });
});

/** The real `machine policy local enable` on `dir` (passphrase typed twice, hint left empty). */
async function enableLocal(dir: string): Promise<void> {
  const queue = [LOCAL_PASS, LOCAL_PASS];
  const r = await cli(dir, ['policy', 'local', 'enable'], async () => queue.shift() ?? '', { ask: async (l) => (l.includes('Hint') ? '' : 'y') });
  expect(r.code, r.err).toBe(0);
  expect(loadNetwork(dir, Math.floor(Date.now() / 1000)).policyMode).toBe('local');
}

async function startDaemon(dir: string): Promise<string> {
  const daemon = await startMachineDaemon(dir, { port: 0, version: 'e2e', peerPort: 0, peerHost: '127.0.0.1', advertise: [], inbox: { timer: idleTimer }, log: () => undefined });
  stop = daemon.stop;
  return `127.0.0.1:${daemon.peerPort}`;
}

function manifestFile(): string {
  const file = join(root, 'manifest.json');
  writeFileSync(file, JSON.stringify(MANIFEST));
  return file;
}

/** The signed notice-recipients list (real core function) that lets the admin machine resolve a set on the target `b`. */
async function installRecipients(): Promise<void> {
  const key = await unlockAdminKey(a, async () => adminPass);
  const pin = readAdminPin(b);
  installNoticeRecipients(b, signNoticeRecipients({ v: 1, adminKeyId: pin.adminKeyId, serial: 1, issuedAt: 1, recipients: [readMachine(a).uuid] }, key.privateKeyPkcs8), pin.adminPublicKey);
}

describe('machine batch-allow towards a target in policy mode local', () => {
  it('the target stores the set; its owner reads it; the printed approval route does not exist there; the admin machine can only deny', async () => {
    await enableLocal(b);
    const address = await startDaemon(b);
    await installRecipients();

    // The caller: accepted, stored, exit 0, and told that the owner decides "on the admin machine".
    const sent = await cli(a, ['batch-allow', 'laptop', '--manifest', manifestFile(), '--address', address, '--no-wake', '--shell', SHELL], undefined, { allowLoopbackPeers: true });
    expect(sent.code, sent.err).toBe(0);
    expect(sent.out).toMatch(/^\[ok\] set sent to laptop: local set/);
    expect(sent.out).toMatch(/1\. one \[cmd\] cmd one {2}waiting/);
    expect(sent.out).toContain('the owner decides it on the Requests page of the admin machine, or with `machine requests laptop` (lists the set) and `machine admin allow-set laptop <set-id> --entries <numbers> | --all-entries | --deny`');
    const stored = readAllowSets(b).sets;
    expect(stored).toHaveLength(1);
    expect(stored[0]?.name).toBe('local set');
    const id = (stored[0]?.id ?? '').slice(0, 8);

    // The owner machine: `machine requests` lists the set and says (MACH-161 text) that it cannot be approved there.
    const own = await cli(b, ['requests']);
    expect(own.code, own.err).toBe(0);
    expect(own.out).toContain('laptop (local mode): nothing waiting, no refused request');
    expect(own.out).toContain('ALLOW SETS on laptop (1 waiting)');
    expect(own.out).toContain('this set cannot be approved on a machine');
    expect(own.out).toContain('`machine policy allow` on laptop');
    // The admin machine reads the same.
    const remote = await cli(a, ['requests', 'laptop', '--address', address], async () => adminPass);
    expect(remote.code, remote.err).toBe(0);
    expect(remote.out).toContain('this set cannot be approved on a machine');

    // The route the caller was told about, run on the owner machine, fails: `allow-set` is an admin command and it holds no admin key.
    const ownDeny = await cli(b, ['admin', 'allow-set', 'laptop', id, '--deny']);
    expect(ownDeny.code).toBe(1);
    expect(ownDeny.err).toContain('this machine has no admin key');

    // The admin machine, which does not own the list, CAN deny the set; the caller then reads "denied".
    const denied = await cli(a, ['admin', 'allow-set', 'laptop', id, '--deny', '--address', address], async () => adminPass);
    expect(denied.code, denied.err).toBe(0);
    expect(denied.out).toContain('[ok] denied the set "local set"');
    const status = await cli(a, ['batch-allow', 'laptop', '--manifest', manifestFile(), '--status', '--address', address, '--no-wake', '--shell', SHELL], undefined, { allowLoopbackPeers: true });
    expect(status.out).toMatch(/state denied/);
  });

  it('the admin machine signs for a local-mode target without any warning (a signature the target does not honor: network.ts:587)', async () => {
    await enableLocal(b);
    const address = await startDaemon(b);
    await installRecipients();
    await cli(a, ['batch-allow', 'laptop', '--manifest', manifestFile(), '--address', address, '--no-wake', '--shell', SHELL], undefined, { allowLoopbackPeers: true });
    const id = (readAllowSets(b).sets[0]?.id ?? '').slice(0, 8);
    const signed = await cli(a, ['admin', 'allow-set', 'laptop', id, '--all-entries', '--for', '1h', '--address', address], async () => adminPass, { ask: async () => 'y', allowLoopbackPeers: true });
    expect(signed.code, signed.err).toBe(0);
    expect(signed.out).toContain('adds 3, already allowed 0, renews 0');
    expect(signed.out + signed.err).not.toMatch(/policy mode|own allow list/i);
  });

  it('when the admin machine is itself the local-mode target: the set is stored there, `machine requests` lists it, deny works, signing is refused with cause and fix', async () => {
    await enableLocal(a);
    const address = await startDaemon(a);
    const sent = await cli(b, ['batch-allow', 'desktop', '--manifest', manifestFile(), '--address', address, '--no-wake', '--shell', SHELL], undefined, { allowLoopbackPeers: true });
    expect(sent.code, sent.err).toBe(0);
    expect(sent.out).toMatch(/^\[ok\] set sent to desktop: local set/);
    const stored = readAllowSets(a).sets;
    expect(stored).toHaveLength(1);
    const id = (stored[0]?.id ?? '').slice(0, 8);

    const own = await cli(a, ['requests']);
    expect(own.code, own.err).toBe(0);
    expect(own.out).toContain('ALLOW SETS on desktop (1 waiting)');
    expect(own.out).toContain('this set cannot be approved on a machine');

    const refused = await cli(a, ['admin', 'allow-set', 'desktop', id, '--all-entries', '--for', '1h'], async () => adminPass, { ask: async () => 'y' });
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('this machine manages its own allow list (policy mode local): an admin signature would be refused here. Use `machine policy allow -- <command>` on this machine, or `machine policy delegate` to give the list back to the admin first. Nothing was signed');

    const denied = await cli(a, ['admin', 'allow-set', 'desktop', id, '--deny'], async () => adminPass);
    expect(denied.code, denied.err).toBe(0);
    expect(denied.out).toContain('[ok] denied the set "local set"');
  });
});
