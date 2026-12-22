import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newCandidacyRandom, reencryptAdminKey, type AdminKeyEnvelope } from '@wadeck-app/machine-core';
import { adminKeyFile } from './admin.js';
import { copyLedgerFile, readCopyLedger } from './adminKeyCopyLedger.js';
import { startFakeRelay, type FakeRelay } from './fakeRelay.js';
import { readMachine } from './identity.js';
import { exportMachineInfo, loadNetwork } from './network.js';
import { relayAdminFile } from './relayStore.js';
import { cli, makeAdmin, ok, type TestAdmin } from './testing.js';

// Every admin command with NO admin relay token (relay-free.md section 10): it signs as ever (admin key and passphrase), delivers directly to the machines that can be dialled and NAMES the
// ones that cannot, with the exact command that sends it later. Exit 0 when what was decided stands; non-zero only when the action itself failed. Nothing goes to a relay.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const yes = async () => 'y';

let root: string;
let adminDir: string;
let relay: FakeRelay;
let admin: TestAdmin;

const dirOf = (name: string) => join(root, name);
const uuidOf = (name: string) => readMachine(dirOf(name)).uuid;
const pass = async () => admin.passphrase;
const nowSeconds = () => Math.floor(Date.now() / 1000);
/** What reached the relay since the token was removed: must stay empty (PUT inbox, DELETE machine). */
let mark = 0;
let tokenText = '';
const relayWrites = () => relay.requests.slice(mark).filter((q) => (q.method === 'PUT' && /\/inbox\//.test(q.path)) || (q.method === 'DELETE' && !/\/inbox\//.test(q.path)));
const adminCli = (args: string[], ask: (l: string) => Promise<string> = yes) => cli(adminDir, args, pass, { ask });

async function enroll(name: string): Promise<void> {
  const info = exportMachineInfo(dirOf(name));
  const id = `cand-${name}`;
  relay.addCandidacy(id, { name: info.name, hostname: 'h', identityPublicKey: info.identityPublicKey, random: newCandidacyRandom(), uuid: info.uuid });
  const result = await cli(adminDir, ['admin', 'approve', id, '--relay', relay.url], pass, { ask: yes });
  if (result.code !== 0) throw new Error(`approve ${name} failed: ${result.err}`);
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-relayfree-cmds-'));
  adminDir = dirOf('desktop');
  for (const name of ['desktop', 'laptop', 'server']) {
    mkdirSync(dirOf(name));
    await ok(dirOf(name), ['init', '--name', name]);
  }
  relay = await startFakeRelay();
  admin = makeAdmin(adminDir);
  await ok(adminDir, ['admin', 'login', '87654321', '--full-access', '--relay', relay.url]);
  await enroll('laptop');
  await enroll('server');
  tokenText = readFileSync(relayAdminFile(adminDir), 'utf8');
  // The relay-free world: the admin token is gone, no peer has a daemon or a known address, so every machine is offline.
  rmSync(relayAdminFile(adminDir));
  mark = relay.requests.length;
});
afterEach(async () => {
  await relay.close();
  rmSync(root, { recursive: true, force: true });
});

const offlineLine = (text: string, names: string[]) => {
  expect(text).toMatch(/\[warn\] .* stands; not told yet: /);
  for (const name of names) expect(text).toContain(name);
};

describe('policy family: allow, block, sign-policy, distribute --policy', () => {
  it('allow: signed and recorded, the offline target is named with the exact retry, exit 0, nothing sent to a relay', async () => {
    const r = await adminCli(['admin', 'allow', 'laptop', '--shell', SHELL, '--', 'echo', 'x']);
    expect(r.code, r.err).toBe(0);
    offlineLine(r.out, ['laptop']);
    expect(r.out).toMatch(/machine admin distribute --policy /);
    // The row of the machine, one warning and one Fix: the old [ok] sentence that repeated them is gone.
    expect(r.out).toMatch(/laptop +waiting: offline, not told yet/);
    expect(r.out).not.toMatch(/is signed and recorded here/);
    expect(r.out).not.toMatch(/relay inbox of/);
    expect(r.err).not.toMatch(/no admin relay token/);
    expect(relayWrites()).toEqual([]);
  });

  it('allow --out: the file is written AND the delivery is attempted (the old message that sent the person to `policy install` is gone)', async () => {
    const out = join(root, 'p.json');
    const r = await adminCli(['admin', 'allow', 'laptop', '--shell', SHELL, '--out', out, '--', 'echo', 'x']);
    expect(r.code, r.err).toBe(0);
    expect(existsSync(out)).toBe(true);
    expect(r.out).toContain(`machine admin distribute --policy ${out}`);
  });

  it('block: same, and says the block is NOT in force there yet', async () => {
    const r = await adminCli(['admin', 'block', 'laptop', '--shell', SHELL, '--', 'echo', 'x']);
    expect(r.code, r.err).toBe(0);
    offlineLine(r.out, ['laptop']);
    expect(r.out).toMatch(/\[warn\] the block is NOT in force on "laptop" yet/);
    expect(relayWrites()).toEqual([]);
  });

  it('sign-policy: the file is written, exit 0 (it was exit 1 with "[fail] policy NOT distributed"), the target is named offline', async () => {
    const draft = join(root, 'draft.json');
    writeFileSync(draft, JSON.stringify({ v: 1, target: uuidOf('laptop'), version: 1, baseVersion: 0, defaults: [{ shell: 'sh', command: 'echo hi' }], peers: {} }));
    const out = join(root, 'signed.json');
    const r = await cli(adminDir, ['admin', 'sign-policy', draft, '--out', out], pass);
    expect(r.code, r.err).toBe(0);
    expect(existsSync(out)).toBe(true);
    expect(r.err + r.out).toMatch(/not told yet/);
    expect(r.err).not.toMatch(/\[fail\]/);
    expect(relayWrites()).toEqual([]);
  });

  it('distribute --policy: the same, and safe to run again', async () => {
    const out = join(root, 'p.json');
    await adminCli(['admin', 'allow', 'laptop', '--shell', SHELL, '--out', out, '--', 'echo', 'x']);
    const again = await adminCli(['admin', 'distribute', '--policy', out]);
    expect(again.code, again.err).toBe(0);
    offlineLine(again.out, ['laptop']);
  });
});

describe('machine family: distribute, rename, revoke', () => {
  it('distribute <machine>: tells the other machines and the machine, offline ones named, exit 0', async () => {
    const r = await adminCli(['admin', 'distribute', 'laptop']);
    expect(r.code, r.err).toBe(0);
    offlineLine(r.out, ['laptop', 'server']);
    expect(r.out).toContain(`machine admin distribute ${uuidOf('laptop')}`);
    expect(relayWrites()).toEqual([]);
  });

  it('rename of another machine: the new name stands here, the renamed machine and its peers are named offline, exit 0', async () => {
    const r = await adminCli(['admin', 'rename', 'laptop', 'notebook']);
    expect(r.code, r.err).toBe(0);
    expect(loadNetwork(adminDir, nowSeconds()).directory.machines().map((m) => m.name).sort()).toEqual(['notebook', 'server']);
    expect(r.out + r.err).toMatch(/not told yet/);
    expect(r.out + r.err).not.toMatch(/NOT distributed/);
    expect(relayWrites()).toEqual([]);
  });

  it('rename of this machine: every peer is named offline, exit 0', async () => {
    const r = await adminCli(['admin', 'rename', 'desktop', 'main']);
    expect(r.code, r.err).toBe(0);
    offlineLine(r.out + r.err, ['laptop', 'server']);
    expect(relayWrites()).toEqual([]);
  });

  it('revoke: revoked here, the other peers are named offline (exit 0), and no relay record removal is attempted or reported as a failure', async () => {
    const r = await adminCli(['admin', 'revoke', 'laptop']);
    expect(r.code, r.err).toBe(0);
    expect(loadNetwork(adminDir, nowSeconds()).directory.machines().map((m) => m.name)).toEqual(['server']);
    expect(r.out).toMatch(/server +offline, not told yet/);
    expect(r.out).toContain(`machine admin distribute ${uuidOf('laptop')}`);
    expect(r.err).not.toMatch(/could not remove/);
    expect(relayWrites()).toEqual([]);
  });
});

describe('lists family: alias, notify-to, share-key', () => {
  it('alias set: signed and stored, the machines are named offline, exit 0 (it was exit 1 "NOT distributed")', async () => {
    const r = await adminCli(['admin', 'alias', 'set', 'box', 'server']);
    expect(r.code, r.err).toBe(0);
    offlineLine(r.out + r.err, ['laptop', 'server']);
    expect(r.out + r.err).not.toMatch(/NOT distributed/);
    expect(relayWrites()).toEqual([]);
  });

  it('notify-to: the list is signed, every machine is named offline, and the sentence about a relay inbox is gone', async () => {
    const r = await adminCli(['admin', 'notify-to', 'laptop']);
    expect(r.code, r.err).toBe(0);
    offlineLine(r.out, ['laptop', 'server']);
    expect(r.out).not.toMatch(/read their inbox/);
    expect(relayWrites()).toEqual([]);
  });

  it('share-key: an offline machine is named and is NOT recorded as having received the copy (the next send is not refused as a duplicate)', async () => {
    rmSync(copyLedgerFile(adminDir), { force: true });
    const strong = 'a much longer passphrase 4821 for sharing';
    const before = JSON.parse(readFileSync(adminKeyFile(adminDir), 'utf8')) as AdminKeyEnvelope;
    writeFileSync(adminKeyFile(adminDir), `${JSON.stringify(reencryptAdminKey(before, admin.passphrase, strong), null, 2)}\n`);
    const r = await cli(adminDir, ['admin', 'share-key', '--to', 'laptop'], async () => strong, { ask: yes });
    expect(r.code, r.err).toBe(0);
    offlineLine(r.out + r.err, ['laptop']);
    expect(r.out + r.err).not.toMatch(/was delivered/);
    expect(readCopyLedger(adminDir).some((c) => c.uuid === uuidOf('laptop'))).toBe(false);
    expect(relayWrites()).toEqual([]);
  });
});

describe('forget-relay-record: the one command that only edits the relay', () => {
  it('says there is nothing to forget without a relay, and names `machine admin revoke`', async () => {
    const r = await cli(adminDir, ['admin', 'forget-relay-record', 'laptop'], undefined, { ask: yes });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/nothing to forget/);
    expect(r.err).toMatch(/machine admin revoke/);
    expect(r.err).toMatch(/machine admin login/);
  });
});

describe('with a relay and a token, nothing changes', () => {
  it('allow still stores the policy in the relay inbox', async () => {
    writeFileSync(relayAdminFile(adminDir), tokenText);
    const before = relay.requests.length;
    const r = await adminCli(['admin', 'allow', 'laptop', '--shell', SHELL, '--', 'echo', 'x']);
    expect(r.code, r.err).toBe(0);
    // The relay holds it: the row of the machine says so (relay vocabulary only because a relay is involved).
    expect(r.out).toMatch(/laptop +waiting: .*the relay holds it/);
    expect(relay.requests.slice(before).some((q) => q.method === 'PUT' && /\/inbox\//.test(q.path))).toBe(true);
  });
});
