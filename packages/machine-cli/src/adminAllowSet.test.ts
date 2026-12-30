import { recordPeerMode } from './peerModes.js';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunOptions, RunResult } from '@wadeck-app/machine-exec/src/run.js';
import { signNoticeRecipients } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readAdminPin, unlockAdminKey } from './admin.js';
import { readAllowSets } from './allowSetsStore.js';
import { startMachineDaemon } from './daemonEntry.js';
import { readMachine } from './identity.js';
import type { InboxTimer } from './inboxLoop.js';
import { installNoticeRecipients } from './noticeRecipientsStore.js';
import { cli, provision } from './testing.js';

// The ADMIN side of the sets (allow-set-request.md, slice 2), on real daemons over loopback: `machine requests <machine>` prints one block per open set, `machine
// admin allow-set` signs ONE policy for the chosen entries (y/N then the passphrase, like `machine admin allow`) and marks the set, a Deny records its reason.
// A set grants NOTHING: only the signed policy that the target installs does (hard rule 4).

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const idleTimer: InboxTimer = { set: () => 0, clear: () => undefined };
const okResult: RunResult = { exitCode: 0, stdout: 'done', stderr: '', timedOut: false, truncated: false, outputNotUtf8: false, durationMs: 4 };
const MANIFEST = {
  v: 1,
  name: 'task remote',
  tool: 'task 2026.12.1',
  entries: [
    { id: 'flow-status', text: 'flow status', why: 'list the flows', times: 5 },
    { id: 'flow-show', text: 'flow show <flowId:name> --json', for: '30d' },
    { id: 'plain', text: 'plain command' },
    { id: 'bare', text: 'bare command' },
  ],
};

let root: string;
let a: string;
let b: string;
let address: string;
let passphrase: string;
let runs: RunOptions[];
const stoppers: Array<() => Promise<void>> = [];
const yes = async (): Promise<string> => 'y';
const no = async (): Promise<string> => 'n';
const pass = async (): Promise<string> => passphrase;
const forbidden = (what: string) => async (): Promise<string> => {
  throw new Error(`${what} must not be asked`);
};

async function startTarget(over: { recipients?: boolean } = {}): Promise<void> {
  const daemon = await startMachineDaemon(b, { port: 0, version: 'e2e', peerPort: 0, peerHost: '127.0.0.1', advertise: [], inbox: { timer: idleTimer }, exec: { run: async (o) => (runs.push(o), okResult) }, log: () => undefined });
  stoppers.push(daemon.stop);
  address = `127.0.0.1:${daemon.peerPort}`;
  if (over.recipients !== false) {
    // The admin machine is a notice recipient of the target: the machines the owner trusts to resolve its sets (decision 85).
    const key = await unlockAdminKey(a, pass);
    const pin = readAdminPin(b);
    installNoticeRecipients(b, signNoticeRecipients({ v: 1, adminKeyId: pin.adminKeyId, serial: 5, issuedAt: 5, recipients: [readMachine(a).uuid] }, key.privateKeyPkcs8), pin.adminPublicKey);
  }
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-allow-set-admin-'));
  a = join(root, 'a');
  b = join(root, 'b');
  runs = [];
  passphrase = await provision(root, a, b, [{ shell: SHELL, command: 'plain command' }]);
  // The admin machine knows b reported mode admin (MACH-168 (b): an unknown mode is a warning, which these tests are not about).
  recordPeerMode(a, readMachine(b).uuid, 'admin', 1);
});
afterEach(async () => {
  while (stoppers.length > 0) await stoppers.pop()?.();
  rmSync(root, { recursive: true, force: true });
});

const manifestFile = (m: unknown = MANIFEST): string => {
  const path = join(root, 'manifest.json');
  writeFileSync(path, JSON.stringify(m));
  return path;
};
const send = (m: unknown = MANIFEST) => cli(a, ['batch-allow', 'laptop', '--manifest', manifestFile(m), '--address', address, '--no-wake', '--shell', SHELL, '--json'], undefined, { allowLoopbackPeers: true });
const status = (extra: string[] = []) => cli(a, ['batch-allow', 'laptop', '--manifest', manifestFile(), '--status', '--address', address, '--no-wake', '--shell', SHELL, '--json', ...extra], undefined, { allowLoopbackPeers: true });
const states = async (): Promise<string[]> => (JSON.parse((await status()).out) as { entries: Array<{ state: string }> }).entries.map((e) => e.state);
const allowSet = (id: string, args: string[], ask: (l: string) => Promise<string> = yes, prompt: (l: string) => Promise<string> = pass) =>
  cli(a, ['admin', 'allow-set', 'laptop', id, '--address', address, ...args], prompt, { ask, allowLoopbackPeers: true });
const setId = async (): Promise<string> => (JSON.parse((await send()).out) as { set: { id: string } }).set.id;
const install = async (file: string) => cli(b, ['policy', 'install', file]);

describe('machine requests <machine>: one block per open set', () => {
  it('prints the set (name, tool, who, digest, why, time left), every entry exactly as it would be signed with its number, hint and status, and the command to resolve it', async () => {
    await startTarget();
    const id = await setId();
    const r = await cli(a, ['requests', 'laptop', '--address', address], pass, { allowLoopbackPeers: true });
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/ALLOW SETS/);
    expect(r.out).toContain(id.slice(0, 8));
    expect(r.out).toMatch(/task remote/);
    expect(r.out).toMatch(/task 2026\.12\.1/);
    expect(r.out).toMatch(/from desktop/);
    const digest = readAllowSets(b).sets[0]?.digest.slice(0, 12) as string;
    expect(r.out).toContain(digest);
    expect(r.out).not.toContain(readAllowSets(b).sets[0]?.digest as string);
    expect(r.out).toMatch(/1\.[^\n]*"flow status"[^\n]*5 calls[^\n]*new/);
    expect(r.out).toMatch(/2\.[^\n]*"flow show <flowId:name> --json"[^\n]*\[typed\][^\n]*30d/);
    // Already allowed: not listed, one line says how many (entry 4 keeps its number).
    expect(r.out).not.toContain('"plain command"');
    expect(r.out).toMatch(/1 of \d+ entries already allowed, not listed/);
    expect(r.out).toMatch(/4\.[^\n]*"bare command"[^\n]*no hint/);
    expect(r.out).toContain(`machine admin allow-set laptop ${id.slice(0, 8)} --entries`);
    expect(r.out).toMatch(/grants nothing/);
    for (const line of r.out.split('\n').filter((l) => l.length > 100)) expect.fail(`a line is wider than 100 columns: ${line}`);
  });

  it('--json carries the sets next to everything else', async () => {
    await startTarget();
    const id = await setId();
    const r = await cli(a, ['requests', 'laptop', '--address', address, '--json'], pass, { allowLoopbackPeers: true });
    const doc = JSON.parse(r.out) as { machines: Array<{ answer: { sets?: Array<{ id: string; entries: unknown[] }> } }> };
    expect(doc.machines[0]?.answer.sets?.[0]?.id).toBe(id);
    expect(doc.machines[0]?.answer.sets?.[0]?.entries).toHaveLength(4);
  });

  it('no set waiting: no block, nothing new on the output', async () => {
    await startTarget();
    const r = await cli(a, ['requests', 'laptop', '--address', address], pass, { allowLoopbackPeers: true });
    expect(r.out).not.toMatch(/ALLOW SETS/);
  });
});

describe('machine admin allow-set <machine> <set-id> --entries ...', () => {
  it('signs ONE policy for the chosen entries: the exact text, the lifetime from the manifest (said), y/N then the passphrase once, the file written; the target still refuses until it is installed', async () => {
    await startTarget();
    const id = await setId();
    const out = join(root, 'signed.json');
    const asked: string[] = [];
    const prompts: string[] = [];
    const r = await allowSet(id.slice(0, 8), ['--entries', '1,2', '--out', out], async (l) => (asked.push(l), 'y'), async (l) => (prompts.push(l), passphrase));
    expect(r.code, r.err).toBe(0);
    expect(r.out).not.toMatch(/Policy for|uuid/);
    expect(r.out).toMatch(/Signing\.\.\./);
    expect(r.out).toMatch(/\+ [^\n]*"flow status"[^\n]*5 calls/);
    expect(r.out).toMatch(/\+ [^\n]*"flow show <flowId:name> --json"[^\n]*typed/);
    expect(r.out).toMatch(/lifetime from the manifest/);
    expect(r.out).toMatch(/adds 2/);
    // The size is a fact for the log, not for the screen.
    expect(r.out).not.toMatch(/policy size:/);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatch(/\[y\/N\]/);
    // One unlock reads the set and signs the policy: the passphrase is asked once, never an argument.
    expect(prompts).toHaveLength(1);
    expect(existsSync(out)).toBe(true);
    // Several entries, ONE signature, ONE version: base 1 (the policy of the setup) -> 2, the 2 entries added to the 1 that was there.
    const signedBody = (JSON.parse(readFileSync(out, 'utf8')) as { body: { version: number; baseVersion: number; defaults: unknown[] } }).body;
    expect([signedBody.baseVersion, signedBody.version, signedBody.defaults.length]).toEqual([1, 2, 3]);
    // Signed here, not acknowledged by the target (no delivery in this test): pending, the base of the next edit is still version 1.
    expect(existsSync(join(a, 'policies', `${readMachine(b).uuid}.pending.json`))).toBe(true);
    // Signed is not allowed: nothing runs until the target installs it.
    const before = await cli(a, ['run', 'laptop', '--address', address, '--shell', SHELL, '--no-wait', '--no-wake', '--', 'flow status'], undefined, { allowLoopbackPeers: true });
    expect(before.err).toMatch(/not-listed/);
    expect(runs).toHaveLength(0);
    const installed = await install(out);
    expect(installed.code, installed.err).toBe(0);
    const after = await cli(a, ['run', 'laptop', '--address', address, '--shell', SHELL, '--no-wait', '--no-wake', '--', 'flow status'], undefined, { allowLoopbackPeers: true });
    expect(after.code, after.err).toBe(0);
    expect(runs).toHaveLength(1);
  });

  it('marks the entries that were not picked as declined: the caller reads allowed, declined, allowed (the set is decided, it takes no slot)', async () => {
    await startTarget();
    const id = await setId();
    const out = join(root, 'signed.json');
    const r = await allowSet(id, ['--entries', '1', '--out', out]);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/declined: 2, 4|marked declined/);
    await install(out);
    expect(await states()).toEqual(['allowed', 'declined', 'already-allowed', 'declined']);
    const s = JSON.parse((await status()).out) as { set: { state: string } };
    expect(s.set.state).toBe('partial');
  });

  it('--entries takes entry ids too; --all-entries takes every entry that can be signed and skips the one already allowed, saying so', async () => {
    await startTarget();
    const id = await setId();
    const out = join(root, 'signed.json');
    const r = await allowSet(id, ['--all-entries', '--for', '2d', '--out', out]);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/adds 3/);
    expect(r.out).toMatch(/already allowed 1/);
    expect(r.out).toMatch(/chosen by you/);
    await install(out);
    expect(await states()).toEqual(['allowed', 'allowed', 'already-allowed', 'allowed']);
    const byId = await allowSet(id, ['--entries', 'flow-status', '--out', join(root, 'again.json')]);
    expect(byId.code).not.toBe(0);
  });

  it('without --entries, --all-entries or --deny it signs nothing and lists the entries with the way to choose (exit 2)', async () => {
    await startTarget();
    const id = await setId();
    const out = join(root, 'signed.json');
    const r = await allowSet(id, ['--out', out], forbidden('a question'), forbidden('the passphrase'));
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/--entries/);
    expect(r.err).toMatch(/--all-entries/);
    expect(r.err).toMatch(/--deny/);
    expect(existsSync(out)).toBe(false);
  });

  it('an entry with no lifetime hint and no flag has no lifetime: nothing is signed, the message names the entry and the flags', async () => {
    await startTarget();
    const id = await setId();
    const out = join(root, 'signed.json');
    const r = await allowSet(id, ['--entries', '4', '--out', out]);
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/bare/);
    expect(r.err).toMatch(/--times.*--for.*--until/s);
    expect(r.err).toMatch(/Nothing was signed/);
    expect(existsSync(out)).toBe(false);
  });

  it('refuses an entry that cannot be picked (already allowed), an unknown number and an unknown id: nothing is signed', async () => {
    await startTarget();
    const id = await setId();
    for (const pick of ['3', '9', 'nope']) {
      const r = await allowSet(id, ['--entries', pick, '--out', join(root, `x-${pick}.json`)]);
      expect(r.code, pick).toBe(2);
      expect(existsSync(join(root, `x-${pick}.json`))).toBe(false);
    }
  });

  it('answering no signs nothing, sends nothing and leaves the set waiting (the passphrase was asked once, to READ the set from another machine)', async () => {
    await startTarget();
    const id = await setId();
    const out = join(root, 'signed.json');
    const prompts: string[] = [];
    const r = await allowSet(id, ['--entries', '1', '--out', out], no, async (l) => (prompts.push(l), passphrase));
    expect(prompts).toHaveLength(1);
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/not confirmed/i);
    expect(existsSync(out)).toBe(false);
    expect(await states()).toEqual(['waiting', 'waiting', 'already-allowed', 'waiting']);
  });

  it('a wrong passphrase is asked again (the tries left are said), then the set is read and the policy signed', async () => {
    await startTarget();
    const id = await setId();
    const typed = ['not the passphrase', passphrase];
    const r = await allowSet(id, ['--entries', '1', '--out', join(root, 'signed.json')], async () => 'y', async () => typed.shift() as string);
    expect(r.code, r.err).toBe(0);
    expect(r.err).toContain('Wrong passphrase, try again (2 left)\n');
    expect(r.out).toContain('Signing...\n');
  });

  it('a set id that matches nothing names the sets that wait; an older or empty target says how to check', async () => {
    await startTarget();
    const id = await setId();
    const r = await allowSet('deadbeef', ['--entries', '1', '--out', join(root, 'x.json')]);
    expect(r.code).not.toBe(0);
    expect(r.code).toBe(3);
    expect(r.err.split('\n').slice(1, 3)).toEqual(['[fail] no set whose id starts with "deadbeef" waits on laptop.', 'Fix: machine requests laptop']);
    expect(id).toMatch(/^[0-9a-f-]+$/);
  });

  it('when the target does not list this machine as a notice recipient the policy is still signed and the failure to mark is said loudly with the fix (exit 1)', async () => {
    await startTarget({ recipients: false });
    const id = await setId();
    const out = join(root, 'signed.json');
    const r = await allowSet(id, ['--entries', '1', '--out', out]);
    expect(existsSync(out)).toBe(true);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/not-a-recipient|notice-recipients/);
    expect(r.err).toMatch(/machine admin notify-to/);
    expect(r.err).toMatch(/signed/);
  });

  it('audit: the target records who resolved the set, with ids and counts, never a passphrase or the text of an entry', async () => {
    await startTarget();
    const id = await setId();
    await allowSet(id, ['--entries', '1', '--out', join(root, 'signed.json')]);
    const log = readFileSync(join(b, 'audit.log'), 'utf8');
    expect(log).toContain('allow-set-resolved');
    expect(log).not.toContain(passphrase);
    const line = log.split('\n').find((l) => l.includes('allow-set-resolved')) as string;
    expect(line).not.toContain('flow status');
  });
});

describe('machine admin allow-set <machine> <set-id> --deny', () => {
  it('needs no passphrase and no signature; the caller reads denied with the reason (exit 5 with --wait), nothing is granted', async () => {
    await startTarget();
    const id = await setId();
    const r = await allowSet(id, ['--deny', '--reason', 'not on this machine'], forbidden('a question'), forbidden('the passphrase'));
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/denied/);
    expect(r.out).toMatch(/task remote/);
    const caller = await cli(a, ['batch-allow', 'laptop', '--manifest', manifestFile(), '--status', '--address', address, '--no-wake', '--shell', SHELL], undefined, { allowLoopbackPeers: true });
    expect(caller.out).toMatch(/state denied/);
    expect(caller.out).toMatch(/not on this machine/);
    expect(runs).toHaveLength(0);
    expect(await states()).toEqual(['declined', 'declined', 'already-allowed', 'declined']);
  });

  it('is refused with the fix when the target does not list this machine as a notice recipient', async () => {
    await startTarget({ recipients: false });
    const id = await setId();
    const r = await allowSet(id, ['--deny']);
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/machine admin notify-to/);
  });

  it('--deny cannot be combined with a choice of entries or a lifetime; --reason belongs to --deny', async () => {
    await startTarget();
    const id = await setId();
    expect((await allowSet(id, ['--deny', '--entries', '1'])).code).toBe(2);
    expect((await allowSet(id, ['--deny', '--for', '1d'])).code).toBe(2);
    expect((await allowSet(id, ['--entries', '1', '--reason', 'x'])).code).toBe(2);
  });
});

describe('--wait on the caller side while the owner decides', () => {
  /** A wait that sleeps once: `during` is what the owner does meanwhile (instead of waiting for real seconds). */
  const waitWhile = (during: () => Promise<void>) => {
    let slept = 0;
    return cli(a, ['batch-allow', 'laptop', '--manifest', manifestFile(), '--wait', '60s', '--address', address, '--no-wake', '--shell', SHELL], undefined, {
      allowLoopbackPeers: true,
      timing: {
        nowMs: () => Date.now(),
        pollIntervalMs: 1,
        sleep: async () => {
          slept += 1;
          if (slept > 3) {
            throw new Error('the wait went on: it should have ended');
          }
          if (slept === 1) {
            await during();
          }
        },
      },
    });
  };

  it('exit 5 and the reason when the owner denies the set during the wait', async () => {
    await startTarget();
    const id = await setId();
    const waited = await waitWhile(async () => {
      const r = await allowSet(id, ['--deny', '--reason', 'not on this machine'], forbidden('a question'), forbidden('the passphrase'));
      expect(r.code, r.err).toBe(0);
    });
    expect(waited.code, waited.err).toBe(5);
    expect(waited.err).toMatch(/denied/);
    expect(waited.err).toMatch(/not on this machine/);
    expect(runs).toHaveLength(0);
    expect(await states()).toEqual(['declined', 'declined', 'already-allowed', 'declined']);
  });

  it('exit 4 at once when the owner decided every entry and some are declined (the wait does not run to its end)', async () => {
    await startTarget();
    const id = await setId();
    const out = join(root, 'signed.json');
    const waited = await waitWhile(async () => {
      const r = await allowSet(id, ['--entries', '1', '--out', out]);
      expect(r.code, r.err).toBe(0);
      expect((await install(out)).code).toBe(0);
    });
    expect(waited.code, waited.err).toBe(4);
    expect(waited.err).toMatch(/owner of laptop decided/);
  });
});

describe('machine admin allow-set on the machine that HOLDS the set (the admin machine is the target)', () => {
  it('reads the set from its own store, signs and installs the policy here, marks the entries it did not pick, and a Deny works without a network exchange', async () => {
    const daemon = await startMachineDaemon(a, { port: 0, version: 'e2e', peerPort: 0, peerHost: '127.0.0.1', advertise: [], inbox: { timer: idleTimer }, exec: { run: async (o) => (runs.push(o), okResult) }, log: () => undefined });
    stoppers.push(daemon.stop);
    const where = `127.0.0.1:${daemon.peerPort}`;
    const m = { v: 1, name: 'tool', entries: [{ id: 'one', text: 'tool one', times: 3 }, { id: 'two', text: 'tool two', for: '1d' }, { id: 'three', text: 'tool three', for: '1d' }] };
    const file = manifestFile(m);
    const sent = await cli(b, ['batch-allow', 'desktop', '--manifest', file, '--address', where, '--no-wake', '--shell', SHELL, '--json'], undefined, { allowLoopbackPeers: true });
    expect(sent.code, sent.err).toBe(0);
    const id = (JSON.parse(sent.out) as { set: { id: string } }).set.id;
    // The owner who sits on the target lists the sets it holds with `machine requests` (no argument, no passphrase: its own store).
    const listed = await cli(a, ['requests']);
    expect(listed.code, listed.err).toBe(0);
    expect(listed.out).toMatch(/ALLOW SETS on desktop/);
    expect(listed.out).toContain(`machine admin allow-set desktop ${id.slice(0, 8)} --entries`);
    const signed = await cli(a, ['admin', 'allow-set', 'desktop', id.slice(0, 8), '--entries', 'one'], pass, { ask: yes });
    expect(signed.code, signed.err).toBe(0);
    expect(signed.out).toMatch(/in force on this machine/);
    expect(signed.out).toMatch(/marked declined/);
    const status = await cli(b, ['batch-allow', 'desktop', '--manifest', file, '--status', '--address', where, '--no-wake', '--shell', SHELL, '--json'], undefined, { allowLoopbackPeers: true });
    expect((JSON.parse(status.out) as { entries: Array<{ state: string }> }).entries.map((e) => e.state)).toEqual(['allowed', 'declined', 'declined']);
    const m2 = { ...m, name: 'tool again' };
    const again = await cli(b, ['batch-allow', 'desktop', '--manifest', manifestFile(m2), '--address', where, '--no-wake', '--shell', SHELL, '--json'], undefined, { allowLoopbackPeers: true });
    const id2 = (JSON.parse(again.out) as { set: { id: string } }).set.id;
    const denied = await cli(a, ['admin', 'allow-set', 'desktop', id2.slice(0, 8), '--deny', '--reason', 'enough'], forbidden('the passphrase'), { ask: forbidden('a question') });
    expect(denied.code, denied.err).toBe(0);
    expect(denied.out).toMatch(/denied/);
    const log = readFileSync(join(a, 'audit.log'), 'utf8');
    expect(log).toContain('allow-set-resolved');
    expect(log).not.toContain(passphrase);
  });
});

// MACH-243: a set whose entry holds the Git for Windows folder (Git Bash rewrote a "/path" before the manifest was made) is refused at signing time, unless --allow-msys-paths.
describe('machine admin allow-set and the Git Bash path rewrite', () => {
  const REWRITTEN = { v: 1, name: 'msys', tool: 'task 2026.12.1', entries: [{ id: 'rw', text: 'cat C:/Program Files/Git/Users/wadeck/x.txt' }] };

  it('refuses the entry before any question or passphrase (cause, real path, flag), then signs with --allow-msys-paths', async () => {
    await startTarget();
    const sent = await cli(a, ['batch-allow', 'laptop', '--manifest', manifestFile(REWRITTEN), '--address', address, '--no-wake', '--shell', SHELL, '--json', '--allow-msys-paths'], undefined, { allowLoopbackPeers: true });
    expect(sent.code, sent.err).toBe(0);
    const id = (JSON.parse(sent.out) as { set: { id: string } }).set.id;
    // The admin passphrase is spent once to read the set from another machine; the question and the signature are never reached.
    const refused = await allowSet(id, ['--all-entries', '--for', '1h'], forbidden('the confirmation'), pass);
    expect(refused.code).not.toBe(0);
    expect(refused.err).toContain('Nothing was signed');
    expect(refused.err).toContain('/Users/wadeck/x.txt');
    expect(refused.err).toContain('--allow-msys-paths');
    const acknowledged = await allowSet(id, ['--all-entries', '--for', '1h', '--allow-msys-paths'], no, pass);
    expect(acknowledged.err).toContain('[warn]');
    expect(acknowledged.err).not.toContain('add --allow-msys-paths');
  });
});
