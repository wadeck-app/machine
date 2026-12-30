import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunOptions, RunResult } from '@wadeck-app/machine-exec/src/run.js';
import { signNoticeRecipients, type SignedPolicy } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readAdminPin, unlockAdminKey } from './admin.js';
import { readAllowSets } from './allowSetsStore.js';
import { startMachineDaemon } from './daemonEntry.js';
import { readMachine } from './identity.js';
import type { InboxTimer } from './inboxLoop.js';
import { installNoticeRecipients } from './noticeRecipientsStore.js';
import { cli, provision, acknowledgeSignedPolicies } from './testing.js';

// #374: a batch-allow manifest may carry `<@name>` entries (command-aliases.md section 7). The target expands them with ITS signed table; the admin reads each entry in
// alias form AND in full, and signs it in alias form inside the same policy that holds the table. A: admin "desktop", B: target "laptop".

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const idleTimer: InboxTimer = { set: () => 0, clear: () => undefined };
const okResult: RunResult = { exitCode: 0, stdout: 'done', stderr: '', timedOut: false, truncated: false, outputNotUtf8: false, durationMs: 4 };
const ALIASED = { v: 1, name: 'task remote', entries: [{ id: 'flow-status', text: '<@flow> status' }, { id: 'flow-show', text: '<@flow> show <id:name>', for: '30d' }] };

let root: string;
let a: string;
let b: string;
let address: string;
let passphrase: string;
let runs: RunOptions[];
const stoppers: Array<() => Promise<void>> = [];
const yes = async (): Promise<string> => 'y';
const pass = async (): Promise<string> => passphrase;

beforeEach(async () => {
  acknowledgeSignedPolicies(true);
  root = mkdtempSync(join(tmpdir(), 'machine-allow-set-alias-'));
  a = join(root, 'a');
  b = join(root, 'b');
  runs = [];
  passphrase = await provision(root, a, b, [{ shell: SHELL, command: 'plain command' }]);
});
afterEach(async () => {
  acknowledgeSignedPolicies(false);
  while (stoppers.length > 0) await stoppers.pop()?.();
  rmSync(root, { recursive: true, force: true });
});

async function startTarget(): Promise<void> {
  const daemon = await startMachineDaemon(b, { port: 0, version: 'e2e', peerPort: 0, peerHost: '127.0.0.1', advertise: [], inbox: { timer: idleTimer }, exec: { run: async (o) => (runs.push(o), okResult) }, log: () => undefined });
  stoppers.push(daemon.stop);
  address = `127.0.0.1:${daemon.peerPort}`;
  const key = await unlockAdminKey(a, pass);
  const pin = readAdminPin(b);
  installNoticeRecipients(b, signNoticeRecipients({ v: 1, adminKeyId: pin.adminKeyId, serial: 5, issuedAt: 5, recipients: [readMachine(a).uuid] }, key.privateKeyPkcs8), pin.adminPublicKey);
}

const file = (name: string, m: unknown): string => {
  const path = join(root, name);
  writeFileSync(path, JSON.stringify(m));
  return path;
};
const send = (m: unknown) => cli(a, ['batch-allow', 'laptop', '--manifest', file('manifest.json', m), '--address', address, '--no-wake', '--shell', SHELL, '--json'], undefined, { allowLoopbackPeers: true });
const defineFlow = async (): Promise<void> => {
  const out = join(root, 'alias.json');
  const r = await cli(a, ['admin', 'cmd-alias', 'set', 'laptop', 'flow', 'echo flow', '--out', out], pass, { ask: yes });
  expect(r.code, r.err).toBe(0);
  expect((await cli(b, ['policy', 'install', out])).code).toBe(0);
};

describe('machine batch-allow --check with an alias entry (offline)', () => {
  it('accepts it, checks the shape only and says so (the table of the target is not known offline); the alias form is in the output', async () => {
    const r = await cli(root, ['batch-allow', 'laptop', '--manifest', file('m.json', ALIASED), '--check', '--shell', SHELL]);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('<@flow> show <id:name>');
    expect(r.out).toMatch(/not expanded/);
    // #377: the exact next step, with the machine, that shows the expansion and creates nothing.
    expect(r.out).toContain('machine batch-allow laptop --manifest');
    expect(r.out).toMatch(/--status/);
    expect(r.out).toMatch(/creates nothing/);
    expect(r.out).toMatch(/\[info\] 2 entries name a command alias/);
    const json = await cli(root, ['batch-allow', 'laptop', '--manifest', file('m.json', ALIASED), '--check', '--shell', SHELL, '--json']);
    expect(JSON.parse(json.out)).toMatchObject({ valid: true, summary: { items: [{ aliases: ['flow'], kind: 'exact' }, { aliases: ['flow'], kind: 'typed' }] } });
  });

  it('a nested alias, a glued alias and a definition that nests another alias are refused', async () => {
    for (const bad of [{ ...ALIASED, aliases: [{ name: 'flow', text: 'x <@other>' }] }, { v: 1, name: 'n', entries: [{ id: 'a', text: 'x<@flow>' }] }, { v: 1, name: 'n', entries: [{ id: 'a', text: '<@flow:int> x' }] }]) {
      const r = await cli(root, ['batch-allow', 'laptop', '--manifest', file('bad.json', bad), '--check', '--shell', SHELL]);
      expect(r.code).toBe(1);
      expect(r.err).toMatch(/Fix:/);
    }
  });
});

describe('the target and the admin read alias entries with the signed table', () => {
  it('an unknown alias is refused when the set is sent: nothing stored, the fix is named', async () => {
    await startTarget();
    const r = await send(ALIASED);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain('machine admin cmd-alias set');
    expect(r.err).toContain('flow');
    expect(readAllowSets(b).sets).toHaveLength(0);
  });

  it('requests shows alias form and full line; allow-set signs the alias form in ONE v5 policy with the table, shows the expansion, and the target then allows it', async () => {
    await startTarget();
    await defineFlow();
    const sent = await send(ALIASED);
    expect(sent.code, sent.err).toBe(0);
    const id = (JSON.parse(sent.out) as { set: { id: string } }).set.id;
    // The stored set keeps the alias form (never the expansion).
    expect(JSON.stringify(readAllowSets(b).sets[0]?.manifest)).toContain('<@flow> status');
    expect(JSON.stringify(readAllowSets(b).sets[0]?.manifest)).not.toContain('echo flow');

    const listed = await cli(a, ['requests', 'laptop', '--address', address], pass, { allowLoopbackPeers: true });
    expect(listed.out).toContain('"<@flow> status"');
    expect(listed.out).toContain('expands to: echo flow status');
    expect(listed.out).toContain('expands to: echo flow show <id:name>');

    const out = join(root, 'signed.json');
    const r = await cli(a, ['admin', 'allow-set', 'laptop', id.slice(0, 8), '--address', address, '--all-entries', '--for', '2d', '--out', out], pass, { ask: yes, allowLoopbackPeers: true });
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/\+ [^\n]*<@flow> status/);
    expect(r.out).toContain('expands to: echo flow status');
    expect(r.out).toMatch(/command aliases need a recent build on "laptop".*machine cli update/);
    const signed = JSON.parse(readFileSync(out, 'utf8')) as SignedPolicy;
    expect(signed.body).toMatchObject({ v: 5, aliases: [{ name: 'flow', text: 'echo flow' }] });
    expect(signed.body.defaults.map((e) => (e as { command?: string; template?: string }).command ?? (e as { template?: string }).template)).toEqual(expect.arrayContaining(['<@flow> status', '<@flow> show <id:name>']));
    expect((await cli(b, ['policy', 'install', out])).code).toBe(0);
    const status = await cli(a, ['batch-allow', 'laptop', '--manifest', file('manifest.json', ALIASED), '--status', '--address', address, '--no-wake', '--shell', SHELL, '--json'], undefined, { allowLoopbackPeers: true });
    expect((JSON.parse(status.out) as { entries: Array<{ state: string }> }).entries.map((e) => e.state)).toEqual(['allowed', 'allowed']);
  });

  it('the copy held here is forgotten: the table the admin signs from is the one READ from the target (the alias is there), so the set is signed, not refused', async () => {
    await startTarget();
    await defineFlow();
    const sent = await send(ALIASED);
    const id = (JSON.parse(sent.out) as { set: { id: string } }).set.id;
    // Before the read of the target (MACH-174 C) this left the admin with an empty table and the set was refused; the target holds the alias, so it is the base now.
    rmSync(join(a, 'policies'), { recursive: true, force: true });
    const out = join(root, 'none.json');
    const r = await cli(a, ['admin', 'allow-set', 'laptop', id.slice(0, 8), '--address', address, '--all-entries', '--for', '2d', '--out', out], pass, { ask: yes, allowLoopbackPeers: true });
    expect(r.code, r.err).toBe(0);
    const signed = JSON.parse(readFileSync(out, 'utf8')) as SignedPolicy;
    expect(signed.body).toMatchObject({ v: 5, aliases: [{ name: 'flow', text: 'echo flow' }] });
  });
});

describe('batch-allow --status and the submit answer print what each alias entry stands for (#377)', () => {
  const statusOf = (m: unknown, ...more: string[]) => cli(a, ['batch-allow', 'laptop', '--manifest', file('manifest.json', m), '--status', '--address', address, '--no-wake', '--shell', SHELL, ...more], undefined, { allowLoopbackPeers: true });

  it('--status with NO stored set shows "expands to:" under each alias entry (computed by the target), says it is a preview, and stores nothing', async () => {
    await startTarget();
    await defineFlow();
    const r = await statusOf(ALIASED);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('expands to: echo flow status');
    expect(r.out).toContain('expands to: echo flow show <id:name>');
    expect(r.out).toMatch(/preview/i);
    expect(r.out).not.toMatch(/already allowed/);
    expect(readAllowSets(b).sets).toHaveLength(0);
  });

  it('--status --json carries the expansion on the entry', async () => {
    await startTarget();
    await defineFlow();
    const r = await statusOf(ALIASED, '--json');
    expect(r.code, r.err).toBe(0);
    expect((JSON.parse(r.out) as { entries: Array<{ expanded?: string }> }).entries.map((e) => e.expanded)).toEqual(['echo flow status', 'echo flow show <id:name>']);
  });

  it('the submit answer prints it too', async () => {
    await startTarget();
    await defineFlow();
    const r = await cli(a, ['batch-allow', 'laptop', '--manifest', file('manifest.json', ALIASED), '--address', address, '--no-wake', '--shell', SHELL], undefined, { allowLoopbackPeers: true });
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('expands to: echo flow status');
    expect(readAllowSets(b).sets).toHaveLength(1);
  });

  it('--status with an unknown alias is refused with the fix, nothing stored', async () => {
    await startTarget();
    const r = await statusOf(ALIASED);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain('machine admin cmd-alias set');
    expect(readAllowSets(b).sets).toHaveLength(0);
  });
});
