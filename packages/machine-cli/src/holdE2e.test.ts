import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startMachineDaemon } from './daemonEntry.js';
import { readMachine } from './identity.js';
import { findNoticeEnd } from './noticeEnds.js';
import type { InboxTimer } from './inboxLoop.js';
import { cli, ok, provision } from './testing.js';

// `machine run --wait` through real daemons on loopback (hold-for-approval.md): the caller waits on A, the owner of B allows or denies.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const idleTimer: InboxTimer = { set: () => 0, clear: () => undefined };

let root: string;
let a: string;
let b: string;
let passphrase: string;
let address: string;
const stoppers: Array<() => Promise<void>> = [];

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-hold-e2e-'));
  a = join(root, 'a');
  b = join(root, 'b');
  passphrase = await provision(root, a, b, [{ shell: SHELL, command: 'echo listed' }]);
  const daemon = await startMachineDaemon(b, { port: 0, version: 'e2e', peerPort: 0, peerHost: '127.0.0.1', advertise: [], inbox: { timer: idleTimer }, log: () => undefined });
  stoppers.push(daemon.stop);
  address = `127.0.0.1:${daemon.peerPort}`;
});
afterEach(async () => {
  while (stoppers.length > 0) await stoppers.pop()?.();
  rmSync(root, { recursive: true, force: true });
});

const runWaiting = (wait: string, command: string[], extra: string[] = [], shell: string = SHELL) =>
  cli(a, ['run', 'laptop', '--address', address, '--shell', shell, '--wait', wait, ...extra, '--', ...command], undefined, { allowLoopbackPeers: true, waitProgressMs: 100 });

/** The id (full) of the request B lists as waiting. */
async function waitingId(): Promise<string> {
  for (let i = 0; i < 200; i++) {
    const r = await cli(b, ['requests', '--json']);
    const waiting = (JSON.parse(r.out) as { summary: { waiting: Array<{ id: string }> } }).summary.waiting;
    if (waiting.length > 0) {
      return waiting[0]!.id;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('the request was never held');
}

async function allow(command: string, shell: string = SHELL): Promise<void> {
  const target = readMachine(b).uuid;
  writeFileSync(join(root, 'draft2.json'), JSON.stringify({ v: 1, target, version: 2, baseVersion: 1, defaults: [{ shell: SHELL, command: 'echo listed' }, { shell, command }], peers: {} }));
  await ok(a, ['admin', 'sign-policy', '--no-distribute', join(root, 'draft2.json'), '--out', join(root, 'policy-b2.json')], async () => passphrase);
  await ok(b, ['policy', 'install', join(root, 'policy-b2.json')]);
}

describe('machine run --wait', () => {
  it('runs the command at once when the owner allows it during the wait, and the progress goes to stderr only', async () => {
    const pending = runWaiting('10s', ['echo', 'hello-held'], ['--json']);
    await waitingId();
    // The listing the owner sees: waiting, not refused.
    const listing = await cli(b, ['requests']);
    expect(listing.out).toMatch(/WAITING/);
    await allow('echo hello-held');
    const r = await pending;
    expect(r.code, r.err).toBe(0);
    // One document on stdout, whatever was printed while waiting.
    expect((JSON.parse(r.out) as { stdout: string }).stdout).toContain('hello-held');
    expect(r.err).toMatch(/no answer yet: waiting for approval on laptop or still running \(\d+ s left\)/);
    expect(r.err).not.toMatch(/\[fail\]/);
  });

  it('answers refused: denied, with the reason of the owner, when the owner denies it; Deny needs no passphrase', async () => {
    const pending = runWaiting('10s', ['echo', 'nope']);
    const id = await waitingId();
    const denied = await cli(b, ['requests', '--deny', id.slice(0, 8), '--reason', 'not today']);
    expect(denied.code, denied.err).toBe(0);
    expect(denied.out).toMatch(/denied/);
    const r = await pending;
    expect(r.code).toBe(255);
    // The same line for a Deny of the CLI and of the page: the owner text follows "denied:".
    expect(r.err).toContain('refused by laptop: denied: not today');
    // The owner already answered: there is nothing to allow in this message.
    expect(r.err).not.toContain('To allow it');
    // The request is no longer waiting.
    const after = await cli(b, ['requests', '--json']);
    expect((JSON.parse(after.out) as { summary: { waiting: unknown[] } }).summary.waiting).toEqual([]);
  });

  it('a Deny without a reason says so: "denied by the owner, no reason given", and the log rows carry the owner text of a Deny with one', async () => {
    const pending = runWaiting('10s', ['echo', 'nope2']);
    const id = await waitingId();
    expect((await cli(b, ['requests', '--deny', id.slice(0, 8)])).code).toBe(0);
    const r = await pending;
    expect(r.code).toBe(255);
    expect(r.err).toContain('refused by laptop: denied by the owner, no reason given');
    expect(r.err).not.toContain('denied: denied');
    const sent = await cli(a, ['log', '--sent', '--outcome', 'denied']);
    expect(sent.out).toMatch(/denied/);
    expect(sent.out).not.toContain('no reason given');
  });

  it('the Deny reason is shown in machine log on both machines (caller: sent row, target: received row)', async () => {
    const pending = runWaiting('10s', ['echo', 'nope3']);
    const id = await waitingId();
    expect((await cli(b, ['requests', '--deny', id.slice(0, 8), '--reason', 'not today'])).code).toBe(0);
    await pending;
    const sent = await cli(a, ['log', '--sent', '--outcome', 'denied']);
    expect(sent.out).toContain('denied (not today)');
    const received = await cli(b, ['log', '--received', '--outcome', 'denied']);
    expect(received.out).toContain('denied (not today)');
  });

  it('what the caller asks (--times, --why) is stored with the hold and shown to the owner as the CALLER request, with the allow command pre-filled; nothing is applied', async () => {
    const pending = runWaiting('10s', ['echo', 'asked'], ['--times', '3', '--why', 'rerun after the fix']);
    const id = await waitingId();
    const json = JSON.parse((await cli(b, ['requests', '--json'])).out) as { summary: { waiting: Array<{ ask?: unknown }> } };
    expect(json.summary.waiting[0]?.ask).toEqual({ times: 3, why: 'rerun after the fix' });
    const text = (await cli(b, ['requests'])).out;
    expect(text).toContain('asked by the caller');
    expect(text).toContain('3 calls; reason given: rerun after the fix');
    expect(text).toMatch(/allow: machine admin allow laptop --shell \S+ --times 3 -- "echo asked"/);
    // The audit line of the hold carries it (the daemon reads the pending list from it).
    expect(readFileSync(join(b, 'audit.log'), 'utf8')).toContain('"ask":{"times":3,"why":"rerun after the fix"}');
    // Nothing was allowed by asking: the request is still waiting, and the policy has only its original entry.
    expect((await cli(b, ['allowed'])).out).not.toContain('echo asked');
    await cli(b, ['requests', '--deny', id.slice(0, 8)]);
    await pending;
  });

  it('a permanent ask is flagged as the caller wish, not the owner decision', async () => {
    const pending = runWaiting('10s', ['echo', 'forever'], ['--for', 'permanent']);
    const id = await waitingId();
    const text = (await cli(b, ['requests'])).out;
    expect(text).toMatch(/\[warn\].*permanent.*asked by the caller, not decided by the owner/);
    await cli(b, ['requests', '--deny', id.slice(0, 8)]);
    await pending;
  });

  it.each([
    [['--times', '0'], /--times/],
    [['--times', '5', '--for', '1h'], /only one of --times and --for/],
    [['--for', '999d'], /--for/],
    [['--why', 'café'], /--why must be printable ASCII/],
  ])('refuses %j before any connection, naming the flag and the fix', async (flags, message) => {
    const r = await runWaiting('10s', ['echo', 'x'], flags);
    expect(r.code).toBe(255);
    expect(r.err).toMatch(message);
    const none = await cli(b, ['requests', '--json']);
    expect((JSON.parse(none.out) as { summary: { waiting: unknown[] } }).summary.waiting).toEqual([]);
  });

  it('refuses the ask without a wait: nobody would read it', async () => {
    const r = await cli(a, ['run', 'laptop', '--address', address, '--shell', SHELL, '--no-wait', '--times', '2', '--', 'echo', 'x'], undefined, { allowLoopbackPeers: true });
    expect(r.code).toBe(255);
    expect(r.err).toMatch(/HELD/);
    expect(r.err).toMatch(/--no-wait|does not wait/);
  });

  it('--why only applies to machine run', async () => {
    const r = await cli(a, ['peers', '--why', 'x']);
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/--why only applies to `machine run`/);
  });

  it('refuses a wait outside 10 s to 60 min before any connection, naming the limits', async () => {
    const r = await runWaiting('5s', ['echo', 'x']);
    expect(r.code).toBe(255);
    expect(r.err).toMatch(/10 s to 60 min/);
    const none = await cli(b, ['requests', '--json']);
    expect((JSON.parse(none.out) as { summary: { waiting: unknown[] } }).summary.waiting).toEqual([]);
  });

  it('with --no-wait the refusal is immediate, as before the wait became the default', async () => {
    const r = await cli(a, ['run', 'laptop', '--address', address, '--shell', SHELL, '--no-wait', '--', 'echo', 'later'], undefined, { allowLoopbackPeers: true });
    expect(r.code).toBe(255);
    expect(r.err).toContain('refused by laptop: not-listed:');
  });

  // A shell that does not exist on the platform of the target: the Allow is valid (signed), the daemon cannot start it.
  it('an Allow whose command cannot start ends the wait at once with the refusal cannot-run and its fix, and the page of the owner gets the same cause (not "released", not a 3 min wait)', async () => {
    const BAD = process.platform === 'win32' ? 'sh' : 'cmd';
    const pending = runWaiting('10s', ['echo', 'never-runs'], [], BAD);
    const id = await waitingId();
    await allow('echo never-runs', BAD);
    const r = await pending;
    expect(r.code).toBe(255);
    expect(r.err).toMatch(/refused by laptop: cannot-run: shell "(sh|cmd)" .*use "(cmd|sh)"/);
    // What the Requests page of B asks every 2 s: ended at once, refused, with the cause.
    const end = findNoticeEnd(b, readMachine(b).uuid, id);
    expect(end).toMatchObject({ outcome: 'refused', failure: { reason: 'cannot-run' } });
    expect(end?.failure?.message).toMatch(/policy entry/);
  });
});
