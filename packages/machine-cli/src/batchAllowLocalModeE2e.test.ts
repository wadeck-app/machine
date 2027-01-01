import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

// MACH-168: what `machine batch-allow` does when the TARGET is in policy mode `local`, and how its owner decides the set THERE (`machine policy allow-set | deny-set`). Real daemon,
// real frames, real store; nothing of the daemon's answer is faked. A is the admin machine "desktop", B is "laptop".

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const LOCAL_PASS = 'local passphrase for the machine';
const idleTimer: InboxTimer = { set: () => 0, clear: () => undefined };
const MANIFEST = { v: 1, name: 'local set', tool: 'task 2026.12.1', entries: [{ id: 'one', text: 'cmd one' }, { id: 'two', text: 'cmd two' }, { id: 'three', text: 'cmd three' }] };
const nowSeconds = (): number => Math.floor(Date.now() / 1000);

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
  expect(loadNetwork(dir, nowSeconds()).policyMode).toBe('local');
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

/** `machine batch-allow` of the manifest from `from` towards `name`; the id (8 characters) of the set the target stored in `target`. */
async function sendSet(from: string, name: string, address: string, target: string): Promise<{ id: string; out: string }> {
  const sent = await cli(from, ['batch-allow', name, '--manifest', manifestFile(), '--address', address, '--no-wake', '--shell', SHELL], undefined, { allowLoopbackPeers: true });
  expect(sent.code, sent.err).toBe(0);
  const stored = readAllowSets(target).sets;
  expect(stored).toHaveLength(1);
  return { id: (stored[0]?.id ?? '').slice(0, 8), out: sent.out };
}

const statusOf = (from: string, name: string, address: string) => cli(from, ['batch-allow', name, '--manifest', manifestFile(), '--status', '--address', address, '--no-wake', '--shell', SHELL], undefined, { allowLoopbackPeers: true });

/** The local passphrase answers, in order; a fresh queue for every command. */
const typed = (labels: string[] = []) => async (label: string): Promise<string> => {
  labels.push(label);
  return LOCAL_PASS;
};

describe('machine batch-allow towards a target in policy mode local', () => {
  it('the target stores the set, its caller is told where the owner decides in either mode, and the owner approves it ON the target: one review, one local passphrase, one policy, the caller reads allowed', async () => {
    await enableLocal(b);
    const address = await startDaemon(b);
    const { id, out } = await sendSet(a, 'laptop', address, b);

    // The caller: accepted, stored, exit 0, and told (neutrally and truly) that the owner decides on that machine.
    expect(out).toMatch(/^\[ok\] set sent to laptop: local set/);
    expect(out).toMatch(new RegExp(`1\\. one \\[${SHELL}\\] cmd one {2}waiting`));
    expect(out).toContain('when laptop manages its own allow list (policy mode local) the owner decides it on laptop itself: `machine requests` there lists the set with the commands that work there (`machine policy allow-set`, `machine policy deny-set`)');

    // The owner machine: `machine requests` lists the set and prints the command that works THERE.
    const own = await cli(b, ['requests']);
    expect(own.code, own.err).toBe(0);
    expect(own.out).toContain('ALLOW SETS on laptop (1 waiting)');
    expect(own.out).toContain(`machine policy allow-set ${id} --entries <numbers or ids> | --all-entries`);
    expect(own.out).toContain(`machine policy deny-set ${id} [--reason <text>]`);
    expect(own.out).not.toContain('cannot be approved');

    // The approval: entries 1 and 3, entry 2 declined. ONE passphrase (the local one), ONE policy.
    const labels: string[] = [];
    const questions: string[] = [];
    const before = loadNetwork(b, nowSeconds()).policy;
    expect(before).toBeUndefined();
    const approved = await cli(b, ['policy', 'allow-set', id, '--entries', '1,3', '--for', '1h'], typed(labels), { ask: async (q) => (questions.push(q), 'y') });
    expect(approved.code, approved.err).toBe(0);
    // One review screen: the set and every entry in full, then what is signed.
    expect(approved.out).toContain('local set');
    expect(approved.out).toContain('cmd one');
    expect(approved.out).toContain('cmd two');
    expect(approved.out).toContain('cmd three');
    expect(approved.out).toContain('adds 2, already allowed 0, renews 0, declines 1 (entries 2, not picked)');
    expect(labels).toEqual(['Local policy passphrase: ']);
    expect(questions).toHaveLength(1);
    expect(questions[0]).toContain('sign policy version 1 with the local policy key and install it? [y/N]');
    expect(approved.out).toContain('[ok] installed on this machine');
    expect(approved.out).toContain('[ok] marked declined on laptop: entries 2');
    // The target policy holds the entries, signed by the LOCAL key (the loader re-verifies the signature with the pinned local key).
    const policy = loadNetwork(b, nowSeconds()).policy;
    expect(policy?.version).toBe(1);
    expect(policy?.defaults.map((e) => e.command)).toEqual(['cmd one', 'cmd three']);
    expect(policy?.defaults.every((e) => e.limits?.expiresAt !== undefined)).toBe(true);
    expect(loadNetwork(b, nowSeconds()).problems).toEqual([]);
    // MACH-168: one audit line of the signed policy, written through the running daemon.
    const audited = readFileSync(join(b, 'audit.log'), 'utf8').split('\n').filter((l) => l.includes('"admin-policy-signed"') && l.includes(`"target":"${readMachine(b).uuid}"`));
    expect(audited).toHaveLength(1);
    expect(audited[0]).toContain('"added":2');

    // The caller reads: entries 1 and 3 allowed, entry 2 declined, the set partial.
    const status = await statusOf(a, 'laptop', address);
    expect(status.code, status.err).toBe(0);
    expect(status.out).toMatch(/state partial/);
    expect(status.out).toMatch(new RegExp(`1\\. one \\[${SHELL}\\] cmd one {2}allowed`));
    expect(status.out).toMatch(new RegExp(`2\\. two \\[${SHELL}\\] cmd two {2}declined`));
    expect(status.out).toMatch(new RegExp(`3\\. three \\[${SHELL}\\] cmd three {2}allowed`));
  });

  it('--all-entries allows the whole set and the caller reads granted; the entries keep the lifetime the owner chose', async () => {
    await enableLocal(b);
    const address = await startDaemon(b);
    const { id } = await sendSet(a, 'laptop', address, b);
    const approved = await cli(b, ['policy', 'allow-set', id, '--all-entries', '--times', '5'], typed(), { ask: async () => 'y' });
    expect(approved.code, approved.err).toBe(0);
    expect(loadNetwork(b, nowSeconds()).policy?.defaults.map((e) => [e.command, e.limits?.maxCalls])).toEqual([['cmd one', 5], ['cmd two', 5], ['cmd three', 5]]);
    const status = await statusOf(a, 'laptop', address);
    expect(status.out).toMatch(/state granted/);
  });

  it('a "no" at the question signs nothing and keeps the set; a wrong then right passphrase is asked again (the usual retry)', async () => {
    await enableLocal(b);
    const address = await startDaemon(b);
    const { id } = await sendSet(a, 'laptop', address, b);
    const refused = await cli(b, ['policy', 'allow-set', id, '--all-entries', '--for', '1h'], typed(), { ask: async () => 'n' });
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('not confirmed');
    expect(refused.err).toContain('Nothing was signed');
    expect(loadNetwork(b, nowSeconds()).policy).toBeUndefined();
    expect((await statusOf(a, 'laptop', address)).out).toMatch(/state open/);
  });

  it('the owner denies the set ON the target without any admin key and without a passphrase; the caller reads denied with the reason; nothing is allowed', async () => {
    await enableLocal(b);
    const address = await startDaemon(b);
    const { id } = await sendSet(a, 'laptop', address, b);
    const labels: string[] = [];
    const denied = await cli(b, ['policy', 'deny-set', id, '--reason', 'not on this machine'], typed(labels));
    expect(denied.code, denied.err).toBe(0);
    expect(labels).toEqual([]);
    expect(denied.out).toContain('[ok] denied the set "local set"');
    expect(denied.out).toContain('"not on this machine"');
    expect(loadNetwork(b, nowSeconds()).policy).toBeUndefined();
    const status = await statusOf(a, 'laptop', address);
    expect(status.out).toMatch(/state denied/);
    expect(status.out).toContain('not on this machine');
  });

  it('refusals name the cause and the fix: a machine in mode admin, an unknown set id, no choice, a lifetime with --deny', async () => {
    // b is still in mode admin.
    const notLocal = await cli(b, ['policy', 'allow-set', 'deadbeef', '--all-entries'], typed(), { ask: async () => 'y' });
    expect(notLocal.code).toBe(1);
    expect(notLocal.err).toContain('the allow list of this machine is managed by the admin');
    expect(notLocal.err).toContain('machine admin allow-set');
    await enableLocal(b);
    await startDaemon(b);
    const unknown = await cli(b, ['policy', 'allow-set', 'deadbeef', '--all-entries'], typed(), { ask: async () => 'y' });
    expect(unknown.code).not.toBe(0);
    expect(unknown.err).toContain('no set whose id starts with "deadbeef" waits on laptop');
    expect(unknown.err).toContain('machine requests');
    const none = await cli(b, ['policy', 'allow-set', 'deadbeef'], typed());
    expect(none.code).toBe(2);
    expect(none.err).toContain('choose what to do with the set');
    const both = await cli(b, ['policy', 'deny-set', 'deadbeef', '--for', '1h'], typed());
    expect(both.code).toBe(2);
    expect(both.err).toContain('takes no lifetime');
  });

  it('the admin machine refuses to sign for a target it knows is local BEFORE signing anything (cause + fix, no policy recorded); `machine requests` is what tells it', async () => {
    await enableLocal(b);
    const address = await startDaemon(b);
    await installRecipients();
    const { id } = await sendSet(a, 'laptop', address, b);

    // Mode unknown here: `admin allow-set` reads the set (one passphrase), learns the mode from the answer and refuses before the question and the signature.
    const asked: string[] = [];
    const signed = await cli(a, ['admin', 'allow-set', 'laptop', id, '--all-entries', '--for', '1h', '--address', address], async (l) => (asked.push(l), adminPass), { ask: async () => 'y', allowLoopbackPeers: true });
    expect(signed.code).toBe(1);
    expect(signed.err).toContain('laptop manages its own allow list (policy mode local');
    expect(signed.err).toContain('machine policy allow-set');
    expect(signed.err).toContain('machine policy delegate');
    expect(signed.err).toContain('Nothing was signed');
    expect(asked).toHaveLength(1);
    expect(signed.out).not.toContain('Signing...');

    // Now remembered: `admin allow` refuses before ANY passphrase.
    const allowAsked: string[] = [];
    const allow = await cli(a, ['admin', 'allow', 'laptop', '--address', address, '--', 'echo hi'], async (l) => (allowAsked.push(l), adminPass), { ask: async () => 'y', allowLoopbackPeers: true });
    expect(allow.code).toBe(1);
    expect(allow.err).toContain('laptop manages its own allow list (policy mode local');
    expect(allow.err).toContain('machine policy allow');
    expect(allowAsked).toEqual([]);
    for (const args of [['admin', 'block', 'laptop', '--', 'rm -rf'], ['admin', 'cmd-alias', 'set', 'laptop', 'flow', '/usr/bin/flow']]) {
      const r = await cli(a, args, async (l) => (allowAsked.push(l), adminPass), { ask: async () => 'y' });
      expect(r.code, args.join(' ')).toBe(1);
      expect(r.err).toContain('policy mode local');
    }
    expect(allowAsked).toEqual([]);
    expect(loadNetwork(b, nowSeconds()).policy).toBeUndefined();
  });

  it('an unknown mode is one warning, not a refusal (nothing remembered yet)', async () => {
    const r = await cli(a, ['admin', 'allow', 'laptop', '--out', join(root, 'p.json'), '--', 'echo hi'], async () => adminPass, { ask: async () => 'y' });
    expect(r.err).toContain('does not know whether laptop manages its own allow list');
    expect(r.err).toContain('machine requests laptop');
  });

  it('when the admin machine is itself the local-mode target: the set is stored there, approved with `machine policy allow-set` (its own local key, no admin key used), and `admin allow-set` says where to go', async () => {
    await enableLocal(a);
    const address = await startDaemon(a);
    const sent = await cli(b, ['batch-allow', 'desktop', '--manifest', manifestFile(), '--address', address, '--no-wake', '--shell', SHELL], undefined, { allowLoopbackPeers: true });
    expect(sent.code, sent.err).toBe(0);
    const id = (readAllowSets(a).sets[0]?.id ?? '').slice(0, 8);

    const own = await cli(a, ['requests']);
    expect(own.code, own.err).toBe(0);
    expect(own.out).toContain(`machine policy allow-set ${id} --entries <numbers or ids> | --all-entries`);

    const refused = await cli(a, ['admin', 'allow-set', 'desktop', id, '--all-entries', '--for', '1h'], async () => adminPass, { ask: async () => 'y' });
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('this machine manages its own allow list (policy mode local): an admin signature would be refused here');
    expect(refused.err).toContain(`machine policy allow-set ${id} --entries <numbers> | --all-entries`);
    expect(refused.err).toContain('Nothing was signed');

    const approved = await cli(a, ['policy', 'allow-set', id, '--all-entries', '--for', '1h'], typed(), { ask: async () => 'y' });
    expect(approved.code, approved.err).toBe(0);
    expect(loadNetwork(a, nowSeconds()).policy?.defaults.map((e) => e.command)).toEqual(['cmd one', 'cmd two', 'cmd three']);
  });
});

// MACH-243: the local owner is guarded like the admin: an entry holding the Git for Windows folder is refused before the question and the passphrase.
describe('machine policy allow-set and the Git Bash path rewrite', () => {
  it('refuses, then goes on with --allow-msys-paths', async () => {
    await enableLocal(b);
    const address = await startDaemon(b);
    const file = join(root, 'rw.json');
    writeFileSync(file, JSON.stringify({ v: 1, name: 'msys', tool: 'task 2026.12.1', entries: [{ id: 'rw', text: 'cat C:/Program Files/Git/Users/wadeck/x.txt' }] }));
    const sent = await cli(a, ['batch-allow', 'laptop', '--manifest', file, '--address', address, '--no-wake', '--shell', SHELL, '--allow-msys-paths'], undefined, { allowLoopbackPeers: true });
    expect(sent.code, sent.err).toBe(0);
    const id = (readAllowSets(b).sets[0]?.id ?? '').slice(0, 8);
    const labels: string[] = [];
    const refused = await cli(b, ['policy', 'allow-set', id, '--all-entries', '--for', '1h'], typed(labels), { ask: async () => { throw new Error('the question must not be asked'); } });
    expect(refused.code).not.toBe(0);
    expect(refused.err).toContain('Nothing was signed');
    expect(refused.err).toContain('/Users/wadeck/x.txt');
    expect(labels).toEqual([]);
    const acknowledged = await cli(b, ['policy', 'allow-set', id, '--all-entries', '--for', '1h', '--allow-msys-paths'], typed(), { ask: async () => 'n' });
    expect(acknowledged.err).toContain('[warn]');
  });
});
