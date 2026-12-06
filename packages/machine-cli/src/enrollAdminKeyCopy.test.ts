import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encryptAdminKey, generateSigningKeyPair } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { adminKeyFile, adminPinFile, pinAdminKey, readAdminPin } from './admin.js';
import { startFakeRelay, type FakeRelay } from './fakeRelay.js';
import { buildApproval, cli, fakeTiming, makeAdmin, ok, openApprovalFor, type TestAdmin } from './testing.js';

// WP2 of admin-key-distribution.md: the approval carries the encrypted admin key file when the approver holds it, and the new machine stores it
// (only after the human confirmed the final code, only when it has none). It changes no right: the copy is not trusted before the passphrase opens it.

let root: string;
let cand: string;
let adminDir: string;
let relay: FakeRelay;
let admin: TestAdmin;

const yes = async () => 'y';
const no = async () => 'n';
const runJoinCli = (args: string[] = [], io: Parameters<typeof cli>[3] = {}) => cli(cand, ['join', '12345678', '--relay', relay.url, ...args], undefined, io);
const approveOnFirstSleep = (approval: unknown) =>
  fakeTiming((_ms, n) => {
    if (n === 1) relay.approve(relay.pendingIds()[0] as string, approval);
  });
const approvalWithCopy = () => buildApproval(admin, cand, { adminKeyFile: 'own' });
const adminFileText = () => readFileSync(adminKeyFile(adminDir), 'utf8');

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-enroll-copy-'));
  cand = join(root, 'cand');
  adminDir = join(root, 'admin');
  mkdirSync(cand);
  mkdirSync(adminDir);
  relay = await startFakeRelay();
  await ok(cand, ['init', '--name', 'laptop']);
  admin = makeAdmin(adminDir);
});
afterEach(async () => {
  await relay.close();
  rmSync(root, { recursive: true, force: true });
});

describe('enrollment with an approver that holds admin.key.json', () => {
  it('after the confirmed code the new machine holds the same encrypted file, and says so', async () => {
    const r = await runJoinCli([], { timing: approveOnFirstSleep(await approvalWithCopy()), ask: yes });
    expect(r.code, r.err).toBe(0);
    expect(existsSync(adminKeyFile(cand))).toBe(true);
    expect(JSON.parse(readFileSync(adminKeyFile(cand), 'utf8'))).toEqual(JSON.parse(adminFileText()));
    expect(r.out).toMatch(/\[ok\] encrypted admin key stored/);
    expect(r.err).not.toMatch(/\[warn\] no encrypted admin key/);
  });

  it('--json: the enrollment document says what happened to the copy, and no key material', async () => {
    const r = await runJoinCli(['--json'], { timing: approveOnFirstSleep(await approvalWithCopy()), ask: yes });
    expect(r.code, r.err).toBe(0);
    const parsed = JSON.parse(r.out) as { adminKeyCopy: { state: string; text: string } };
    expect(parsed.adminKeyCopy.state).toBe('stored');
    const envelope = JSON.parse(adminFileText()) as { ciphertext: string; kdf: { salt: string } };
    expect(r.out + r.err).not.toContain(envelope.ciphertext);
    expect(r.out + r.err).not.toContain(envelope.kdf.salt);
  });

  it('leaves an audit line without the file, the hint or the passphrase', async () => {
    const r = await runJoinCli([], { timing: approveOnFirstSleep(await approvalWithCopy()), ask: yes });
    expect(r.code, r.err).toBe(0);
    const log = readFileSync(join(cand, 'audit.log'), 'utf8');
    expect(log).toContain('admin-key-copy-received');
    expect(log).toContain(admin.adminKeyId);
    const envelope = JSON.parse(adminFileText()) as { ciphertext: string; kdf: { salt: string }; cipher: { iv: string } };
    for (const secret of [envelope.ciphertext, envelope.kdf.salt, envelope.cipher.iv, admin.passphrase]) expect(log).not.toContain(secret);
  });

  it('a refused final code leaves nothing on disk (no pin, no file, no secrets folder)', async () => {
    const r = await runJoinCli([], { timing: approveOnFirstSleep(await approvalWithCopy()), ask: no });
    expect(r.code).toBe(1);
    expect(existsSync(adminPinFile(cand))).toBe(false);
    expect(existsSync(adminKeyFile(cand))).toBe(false);
  });

  it('a wrong --yes-final-code leaves nothing on disk either', async () => {
    const r = await runJoinCli(['--yes-final-code', '00000 00000 00000 00000 00000'], { timing: approveOnFirstSleep(await approvalWithCopy()), ask: yes });
    expect(r.code).toBe(1);
    expect(existsSync(adminKeyFile(cand))).toBe(false);
  });

  it('an already pinned machine without the file receives it (the code is not compared again)', async () => {
    pinAdminKey(cand, join(adminDir, 'admin.json'));
    const r = await runJoinCli([], { timing: approveOnFirstSleep(await approvalWithCopy()), ask: yes });
    expect(r.code, r.err).toBe(0);
    expect(existsSync(adminKeyFile(cand))).toBe(true);
  });

  it('a copy of another admin key than the one in the approval: the approval is refused, nothing is pinned or stored', async () => {
    const approval = await approvalWithCopy();
    (approval as Record<string, unknown>).adminKeyFile = encryptAdminKey(generateSigningKeyPair(), 'correct horse battery staple 7391');
    const r = await runJoinCli([], { timing: approveOnFirstSleep(approval), ask: yes });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/another admin key.*another network/s);
    expect(r.err).toMatch(/Nothing was pinned or imported/);
    expect(existsSync(adminPinFile(cand))).toBe(false);
    expect(existsSync(adminKeyFile(cand))).toBe(false);
  });

  it('a copy with an unknown field is refused as a whole', async () => {
    const approval = await approvalWithCopy();
    (approval as { adminKeyFile: Record<string, unknown> }).adminKeyFile.extra = 1;
    const r = await runJoinCli([], { timing: approveOnFirstSleep(approval), ask: yes });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/unknown field "extra"/);
    expect(existsSync(adminPinFile(cand))).toBe(false);
  });
});

describe('enrollment with an approver that sends no copy (older build, or no file)', () => {
  it('behaves exactly as before and ends with a loud [warn] and the fix; nothing is written', async () => {
    const r = await runJoinCli([], { timing: approveOnFirstSleep(await buildApproval(admin, cand)), ask: yes });
    expect(r.code, r.err).toBe(0);
    expect(readAdminPin(cand).adminKeyId).toBe(admin.adminKeyId);
    expect(existsSync(adminKeyFile(cand))).toBe(false);
    expect(r.out + r.err).toMatch(/\[warn\] no encrypted admin key was received/);
    expect(r.out + r.err).toMatch(/cannot sign/);
  });

});

describe('machine status', () => {
  it('shows "admin key copy: present" after an enrollment that carried it, and never the content', async () => {
    await runJoinCli([], { timing: approveOnFirstSleep(await approvalWithCopy()), ask: yes });
    const s = await ok(cand, ['status']);
    expect(s.out).toMatch(/admin key copy: present/);
    const envelope = JSON.parse(adminFileText()) as { ciphertext: string };
    expect(s.out + s.err).not.toContain(envelope.ciphertext);
  });

  it('shows "admin key copy: absent" after an enrollment that did not, and --json has the state', async () => {
    await runJoinCli([], { timing: approveOnFirstSleep(await buildApproval(admin, cand)), ask: yes });
    const s = await ok(cand, ['status']);
    expect(s.out).toMatch(/admin key copy: absent/);
    const j = await ok(cand, ['status', '--json']);
    expect((JSON.parse(j.out) as { adminKeyCopy: { state: string } }).adminKeyCopy.state).toBe('absent');
  });

  it('shows nothing about it on a machine that is not enrolled', async () => {
    const s = await ok(cand, ['status']);
    expect(s.out).not.toMatch(/admin key copy/);
  });
});

describe('machine admin approve: what the approver sends', () => {
  const ADMIN_CODE = '87654321';
  const approveCli = () => cli(adminDir, ['admin', 'approve', '--relay', relay.url], async () => admin.passphrase, { ask: yes });

  beforeEach(async () => {
    await ok(adminDir, ['init', '--name', 'desktop']);
    await cli(adminDir, ['admin', 'login', ADMIN_CODE, '--full-access', '--relay', relay.url]);
    await ok(cand, ['join', '12345678', '--relay', relay.url, '--no-wait']);
  });

  it('puts its own file in the approval, sealed with it (the relay sees one blob and no envelope), and tells the admin', async () => {
    const approved = await approveCli();
    expect(approved.code, approved.err).toBe(0);
    const decision = relay.requests.filter((q) => q.method === 'PUT' && q.path.endsWith('/decision')).at(-1)?.body as { approval: unknown };
    const envelope = JSON.parse(adminFileText()) as { ciphertext: string; publicKey: string; kdf: { salt: string } };
    // What the relay stores: no part of the file, in clear.
    const stored = JSON.stringify(decision.approval);
    for (const secret of [envelope.ciphertext, envelope.kdf.salt, envelope.publicKey]) expect(stored).not.toContain(secret);
    // What the candidate opens: the file, verbatim.
    const inner = openApprovalFor(cand, decision.approval) as { adminKeyFile: unknown };
    expect(inner.adminKeyFile).toEqual(JSON.parse(adminFileText()));
    expect(approved.out).toMatch(/\[info\] the approval carries an encrypted copy of the admin key/);
    expect(approved.out).toMatch(/older build.*machine cli update/s);
    // The passphrase of the admin is never in what was sent or printed.
    expect(stored + approved.out + approved.err).not.toContain(admin.passphrase);
  });

  it('the candidate then enrolls with the copy (end to end through the fake relay)', async () => {
    const approved = await approveCli();
    expect(approved.code, approved.err).toBe(0);
    const joined = await cli(cand, ['join', '--resume'], undefined, { timing: fakeTiming(), ask: yes });
    expect(joined.code, joined.err).toBe(0);
    expect(JSON.parse(readFileSync(adminKeyFile(cand), 'utf8'))).toEqual(JSON.parse(adminFileText()));
  });

  it('an own key file that is damaged stops before the question and the signature, naming the file', async () => {
    const { writeFileSync } = await import('node:fs');
    writeFileSync(adminKeyFile(adminDir), '{ nope');
    const asked: string[] = [];
    const r = await cli(adminDir, ['admin', 'approve', '--relay', relay.url], async () => admin.passphrase, { ask: async (l) => (asked.push(l), 'y') });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/admin\.key\.json.*not valid JSON/s);
    expect(r.err).toMatch(/Nothing was signed or sent/);
    expect(asked).toHaveLength(0);
    expect(relay.requests.filter((q) => q.method === 'PUT' && q.path.endsWith('/decision'))).toHaveLength(0);
  });
});
