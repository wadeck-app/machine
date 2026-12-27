import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readMachine } from './identity.js';
import { loadNetwork } from './network.js';
import { cli, cliRaw, ok, provision } from './testing.js';

// `machine policy block` (mode local, deny-list.md section 5, DL-14) and the warning of both mode changes (DL-16, Q4: the admin blocks are unused in mode local).
// A is the admin machine, B is "laptop": it starts in mode admin with `echo listed` signed by the admin.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const LOCAL_PASS = 'local passphrase for the laptop';
const yes = async () => 'y';
const no = async () => 'n';
const now = () => Math.floor(Date.now() / 1000);

let root: string;
let a: string;
let b: string;
let adminPass = '';

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-policy-block-'));
  a = join(root, 'a');
  b = join(root, 'b');
  adminPass = await provision(root, a, b, [{ shell: SHELL, command: 'echo listed' }]);
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function typed(passphrases: string[], labels: string[] = []): (label: string) => Promise<string> {
  const queue = [...passphrases];
  return async (label) => {
    labels.push(label);
    const next = queue.shift();
    if (next === undefined) {
      throw new Error(`unexpected prompt: ${label}`);
    }
    return next;
  };
}
const enable = (ask = yes) => cli(b, ['policy', 'local', 'enable'], typed([LOCAL_PASS, LOCAL_PASS]), { ask: async (l) => (l.includes('Hint') ? '' : ask()) });
const block = (args: string[], ask: (l: string) => Promise<string> = yes, pass: string[] = [LOCAL_PASS]) => cli(b, ['policy', 'block', ...args], typed(pass), { ask });
const localPolicy = () => loadNetwork(b, now()).policy;

/** An admin policy with blocks installed on laptop (what the admin machine would send). */
async function installAdminBlocks(deny: unknown[], version = 2): Promise<void> {
  const draft = join(root, `admin-${version}-draft.json`);
  const signed = join(root, `admin-${version}.json`);
  writeFileSync(draft, JSON.stringify({ v: 4, target: readMachine(b).uuid, version, baseVersion: version - 1, defaults: [{ shell: SHELL, command: 'echo listed' }], peers: {}, deny }));
  await ok(a, ['admin', 'sign-policy', '--no-distribute', draft, '--out', signed], async () => adminPass);
  await ok(b, ['policy', 'install', signed]);
}

describe('machine policy block (mode local)', () => {
  it('in mode admin it is refused with the way to the admin machine and to mode local, nothing asked', async () => {
    const asked: string[] = [];
    const r = await cli(b, ['policy', 'block', '--shell', SHELL, '--', 'echo blocked'], typed([]), { ask: async (l) => (asked.push(l), 'y') });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/managed by the admin/);
    expect(r.err).toMatch(/machine admin block laptop/);
    expect(r.err).toMatch(/machine policy local enable/);
    expect(asked).toHaveLength(0);
  });

  it('shows the difference, asks y/N then the LOCAL passphrase, signs with the local key, installs under the deny name, no relay', async () => {
    expect((await enable()).code).toBe(0);
    const asked: string[] = [];
    const labels: string[] = [];
    const r = await cli(b, ['policy', 'block', '--shell', SHELL, '--reason', 'not here', '--', 'echo blocked'], typed([LOCAL_PASS], labels), { ask: async (l) => (asked.push(l), 'y') });
    expect(r.code, r.err).toBe(0);
    expect(r.out).not.toMatch(/Policy for/);
    expect(r.out).toContain('Signing...\n');
    expect(r.out).toContain(`+ block ${SHELL}  "echo blocked"  (reason: not here)`);
    expect(asked).toHaveLength(1);
    expect(labels).toEqual(['Local policy passphrase: ']);
    expect(r.out).toContain('[ok] installed on this machine; the daemon applies it within seconds\n');
    expect(existsSync(join(b, 'policy-local-deny.json'))).toBe(true);
    expect(existsSync(join(b, 'policy-local.json'))).toBe(false);
    expect(localPolicy()?.deny).toEqual([{ shell: SHELL, command: 'echo blocked', reason: 'not here' }]);
    expect(r.out + r.err).not.toContain(LOCAL_PASS);
  });

  it('a command given as several plain words is accepted (the quote check looks for whitespace and quotes, not the letter s)', async () => {
    await enable();
    const r = await block(['--shell', SHELL, '--', 'ls', '-la']);
    expect(r.code, r.err).toBe(0);
    expect(r.err).not.toMatch(/spaces or quotes/);
    expect(localPolicy()?.deny).toEqual([{ shell: SHELL, command: 'ls -la' }]);
  });

  it('a word that carries a space or a quote is still refused with the way to pass one quoted argument', async () => {
    await enable();
    const r = await block(['--shell', SHELL, '--', 'grep', 'foo bar', 'file']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/spaces or quotes/);
  });

  it('names the allow entries the block refuses (DL-8) and does not print a sealed-size line (the local policy is not a sealed document)', async () => {
    await enable();
    expect((await cli(b, ['policy', 'allow', '--shell', SHELL, '--', 'echo mine'], typed([LOCAL_PASS]), { ask: yes })).code).toBe(0);
    const r = await block(['--shell', SHELL, '--', 'echo mine']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/this block refuses 1 entry that is allowed now/);
    expect(r.out).toContain('default list #1');
    expect(r.out).not.toMatch(/policy size:/);
  });

  it('a later allow keeps the blocks (DL-10) and an allow of a blocked command is refused with `machine policy block --remove`', async () => {
    await enable();
    expect((await block(['--shell', SHELL, '--', 'echo blocked'])).code).toBe(0);
    const allowed = await cli(b, ['policy', 'allow', '--shell', SHELL, '--', 'echo fine'], typed([LOCAL_PASS]), { ask: yes });
    expect(allowed.code, allowed.err).toBe(0);
    expect(localPolicy()?.deny).toEqual([{ shell: SHELL, command: 'echo blocked' }]);
    expect(localPolicy()?.version).toBe(2);
    const refused = await cli(b, ['policy', 'allow', '--shell', SHELL, '--', 'echo blocked'], typed([LOCAL_PASS]), { ask: yes });
    expect(refused.code).not.toBe(0);
    expect(refused.err).toMatch(/is blocked on/);
    expect(refused.err).toMatch(/machine policy block --remove/);
    expect(localPolicy()?.version).toBe(2);
  });

  it('--remove by text and by index widens: it says so, asks the passphrase and goes back to policy-local.json when no block is left', async () => {
    await enable();
    expect((await block(['--shell', SHELL, '--', 'echo one'])).code).toBe(0);
    expect((await block(['--shell', SHELL, '--', 'echo two'])).code).toBe(0);
    const byText = await block(['--remove', '--shell', SHELL, '--', 'echo one']);
    expect(byText.code, byText.err).toBe(0);
    expect(byText.out).toMatch(/this WIDENS what this machine can run/);
    const byIndex = await block(['--remove', '--index', '1']);
    expect(byIndex.code, byIndex.err).toBe(0);
    expect(localPolicy()?.deny).toBeUndefined();
    expect(existsSync(join(b, 'policy-local.json'))).toBe(true);
    expect(existsSync(join(b, 'policy-local-deny.json'))).toBe(false);
    const gone = await block(['--remove', '--shell', SHELL, '--', 'echo one']);
    expect(gone.err).toMatch(/is not blocked on this machine/);
    expect(gone.err).toMatch(/machine policy allow --list/);
    // A number that is not in the list removes nothing: a failure, unlike a text that is already not blocked (idempotent).
    const badIndex = await block(['--remove', '--index', '9']);
    expect(badIndex.code).toBe(1);
  });

  it('not confirmed: nothing signed; flags that make no sense on a block are refused', async () => {
    await enable();
    const r = await block(['--shell', SHELL, '--', 'echo blocked'], no);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/not confirmed/);
    expect(localPolicy()).toBeUndefined();
    const times = await cliRaw(b, ['policy', 'block', '--times', '2', '--', 'echo blocked']);
    expect(times.code).toBe(2);
    expect(times.err).toMatch(/a block has no lifetime/);
    const peer = await cliRaw(b, ['policy', 'block', '--peer', 'desktop', '--', 'echo blocked']);
    expect(peer.code).toBe(2);
    expect(peer.err).toMatch(/machine-wide/);
    const none = await cliRaw(b, ['policy', 'block']);
    expect(none.code).toBe(2);
    expect(none.err).toMatch(/^\[fail\] `machine policy block` needs a command\.\nFix: machine policy block -- <command>\n/);
  });

  it('policy allow --list shows the Blocked section; machine allowed on this machine too, and its --json carries `blocked`', async () => {
    await enable();
    expect((await block(['--shell', SHELL, '--reason', 'why', '--', 'echo blocked'])).code).toBe(0);
    const list = await cli(b, ['policy', 'allow', '--list']);
    expect(list.out).toContain('Blocked (wins over every allow, for every peer):');
    expect(list.out).toContain(`#1 ${SHELL}  "echo blocked"  (reason: why)`);
    const allowed = await cli(b, ['allowed', 'laptop']);
    expect(allowed.out).toContain('Blocked (wins over every allow, for every peer):');
    const json = JSON.parse((await cli(b, ['allowed', 'laptop', '--json'])).out) as { blocked: unknown[] };
    expect(json.blocked).toEqual([{ index: 1, shell: SHELL, text: 'echo blocked', typed: false, reason: 'why' }]);
  });

  it('help lists it under the group policy', async () => {
    const sub = await cliRaw(b, ['policy', 'block', '--help']);
    expect(sub.code).toBe(0);
    expect(sub.out).toContain('--reason');
    expect((await cliRaw(b, ['policy', '--help'])).out).toMatch(/block \[--shell/);
  });
});

describe('both mode changes say how many blocks stop being enforced (DL-16, Q4)', () => {
  it('delegate -> local: the admin blocks stop applying and are kept unused; the prompt says it and asks even when no allow entry is in force', async () => {
    await installAdminBlocks([{ shell: SHELL, command: 'echo a' }, { shell: SHELL, command: 'echo b' }]);
    const asked: string[] = [];
    const r = await cli(b, ['policy', 'local', 'enable'], typed([LOCAL_PASS, LOCAL_PASS]), { ask: async (l) => (asked.push(l), l.includes('Hint') ? '' : 'y') });
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/2 blocked entries stop being enforced/);
    expect(asked.some((l) => /Stop applying the admin-signed list/.test(l))).toBe(true);
    // Kept on disk, unused (Q4): the local line starts empty.
    expect(existsSync(join(b, 'policy-deny.json'))).toBe(true);
    expect(loadNetwork(b, now()).policy).toBeUndefined();
  });

  it('a single block is said in the singular, and a policy without blocks says nothing about them', async () => {
    await installAdminBlocks([{ shell: SHELL, command: 'echo a' }]);
    const one = await enable();
    expect(one.out).toMatch(/1 blocked entry stops being enforced/);
  });

  it('enable with no block: no line about blocks', async () => {
    const r = await enable();
    expect(r.out).not.toMatch(/blocked entr/);
  });

  it('only blocks and no allow entry: the confirmation is still asked, and "no" changes nothing', async () => {
    const draft = join(root, 'only-draft.json');
    const signed = join(root, 'only.json');
    writeFileSync(draft, JSON.stringify({ v: 4, target: readMachine(b).uuid, version: 2, baseVersion: 1, defaults: [], peers: {}, deny: [{ shell: SHELL, command: 'echo a' }] }));
    await ok(a, ['admin', 'sign-policy', '--no-distribute', draft, '--out', signed], async () => adminPass);
    await ok(b, ['policy', 'install', signed]);
    const r = await enable(no);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/not confirmed/);
    expect(loadNetwork(b, now()).policyMode).toBe('admin');
  });

  it('local -> delegate: the local blocks stop applying, said before the question; the files of both names are moved aside', async () => {
    await enable();
    expect((await block(['--shell', SHELL, '--', 'echo one'])).code).toBe(0);
    expect((await block(['--shell', SHELL, '--', 'echo two'])).code).toBe(0);
    expect(existsSync(join(b, 'policy-local-deny.json'))).toBe(true);
    const r = await cli(b, ['policy', 'delegate'], typed([LOCAL_PASS]), { ask: yes });
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/2 blocked entries stop being enforced/);
    expect(existsSync(join(b, 'policy-local-deny.json'))).toBe(false);
    expect(readFileSync(join(b, readdirArchived(b, 'policy-local-deny.json.archived-')), 'utf8')).toContain('echo one');
    expect(loadNetwork(b, now()).policyMode).toBe('admin');
  });

  it('a leftover local deny file is moved aside by a new enable too (it is not verifiable with the new key)', async () => {
    await enable();
    expect((await block(['--shell', SHELL, '--', 'echo one'])).code).toBe(0);
    // An interrupted delegate: the mode file is gone, the local files stay.
    rmSyncIfThere(join(b, 'policy-mode.json'));
    rmSyncIfThere(join(b, '_secrets_', 'policy.key.json'));
    const again = await enable();
    expect(again.code, again.err).toBe(0);
    expect(again.out).toMatch(/old local policy file was moved/);
    expect(existsSync(join(b, 'policy-local-deny.json'))).toBe(false);
  });
});

function readdirArchived(dir: string, prefix: string): string {
  const found = readdirSync(dir).find((f) => f.startsWith(prefix));
  if (found === undefined) {
    throw new Error(`no file starting with ${prefix} in ${dir}`);
  }
  return found;
}
function rmSyncIfThere(file: string): void {
  if (existsSync(file)) {
    rmSync(file);
  }
}
