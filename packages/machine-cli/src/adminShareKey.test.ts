import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { adminKeyCopyDocumentId, newCandidacyRandom, reencryptAdminKey, SHARED_COPY_ITERATIONS, verifyInboxDocument, type AdminKeyEnvelope, type Json } from '@wadeck-app/machine-core';
import { adminKeyFile } from './admin.js';
import { copyHolder, copyLedgerFile, readCopyLedger, recordCopySent } from './adminKeyCopyLedger.js';
import { runShareKey, type ShareKeyOptions } from './adminShareKey.js';
import { startFakeRelay, type FakeRelay } from './fakeRelay.js';
import { readMachine } from './identity.js';
import { relayAdminFile } from './relayStore.js';
import { exportMachineInfo } from './network.js';
import { cli, makeAdmin, ok, type TestAdmin } from './testing.js';

// WP5 of admin-key-distribution.md (decision 177, D-keycopy-all-machines): `machine admin share-key --to <names>` sends the encrypted admin key to machines that
// are already enrolled, as a signed, sealed `admin-key-copy` document. Delivery is always explicit: there is no --all.

let root: string;
let adminDir: string;
let relay: FakeRelay;
let admin: TestAdmin;

const dirOf = (name: string) => join(root, name);
const uuidOf = (name: string) => readMachine(dirOf(name)).uuid;
const nowSeconds = () => Math.floor(Date.now() / 1000);
const yes = async () => 'y';
const pass = async () => admin.passphrase;
const LOW = 600_000;

async function enroll(name: string) {
  const info = exportMachineInfo(dirOf(name));
  const id = `cand-${name}`;
  relay.addCandidacy(id, { name: info.name, hostname: 'h', identityPublicKey: info.identityPublicKey, random: newCandidacyRandom(), uuid: info.uuid });
  const result = await cli(adminDir, ['admin', 'approve', id, '--relay', relay.url], pass, { ask: yes });
  if (result.code !== 0) throw new Error(`approve ${name} failed: ${result.err}`);
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-sharekey-'));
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
});
afterEach(async () => {
  await relay.close();
  rmSync(root, { recursive: true, force: true });
});

/** Machines enrolled BEFORE the copy existed hold none: forget what the approvals above recorded. */
const forgetApprovals = () => rmSync(copyLedgerFile(adminDir), { force: true });
const inboxCopies = (name: string) => relay.inbox(uuidOf(name)).filter((d) => (d.document as { body: { kind: string } }).body.kind === 'admin-key-copy');
const openCopy = (name: string, document: unknown) =>
  verifyInboxDocument(document, { adminPublicKey: admin.adminPublicKey, selfUuid: uuidOf(name), now: nowSeconds(), identityPrivateKeyPkcs8: readMachine(dirOf(name)).identity.privateKeyPkcs8 });

function options(over: Partial<ShareKeyOptions> = {}) {
  const asked: string[] = [];
  const said: string[] = [];
  const audits: Array<Record<string, Json>> = [];
  let passphrases = 0;
  const o: ShareKeyOptions = {
    references: ['laptop'],
    resend: false,
    prompt: async () => {
      passphrases++;
      return admin.passphrase;
    },
    ask: async (label) => (asked.push(label), 'y'),
    say: (t) => void said.push(t),
    now: nowSeconds,
    audit: async (e) => (audits.push(e), undefined),
    // The cost of the KDF is not what is under test here: the shared target itself is checked by the command-line tests below.
    minIterations: LOW,
    ...over,
  };
  return { o, asked, said, audits, passphrases: () => passphrases };
}

describe('the approval of an enrollment records that a copy left', () => {
  it('the admin machine remembers the machines it sent the file to with their approval', () => {
    expect(readCopyLedger(adminDir).map((c) => [c.name, c.via]).sort()).toEqual([
      ['laptop', 'approval'],
      ['server', 'approval'],
    ]);
  });
});

describe('machine admin share-key: before anything is asked', () => {
  it('refuses a machine that already received a copy, says when and how, and names --resend', async () => {
    const t = options();
    await expect(runShareKey(adminDir, t.o)).rejects.toThrow(/"laptop" already received a copy.*approval.*--resend/s);
    expect(t.asked).toHaveLength(0);
    expect(t.passphrases()).toBe(0);
    expect(inboxCopies('laptop')).toHaveLength(0);
  });

  it('refuses a name that is not a trusted machine, naming the fix', async () => {
    forgetApprovals();
    const t = options({ references: ['nowhere'] });
    await expect(runShareKey(adminDir, t.o)).rejects.toThrow(/nowhere/);
    expect(t.passphrases()).toBe(0);
  });

  it('refuses this machine itself (it holds the file)', async () => {
    forgetApprovals();
    const t = options({ references: ['desktop'] });
    await expect(runShareKey(adminDir, t.o)).rejects.toThrow(/this machine/);
  });

  it('refuses a machine named twice', async () => {
    forgetApprovals();
    const t = options({ references: ['laptop', 'laptop'] });
    await expect(runShareKey(adminDir, t.o)).rejects.toThrow(/named twice/);
  });

  it('refuses without any machine (no --all, no default)', async () => {
    const t = options({ references: [] });
    await expect(runShareKey(adminDir, t.o)).rejects.toThrow(/--to/);
  });

  it('refuses a file under the shared iteration count, naming `machine admin key reencrypt`, before any question or passphrase', async () => {
    forgetApprovals();
    const t = options({ minIterations: SHARED_COPY_ITERATIONS });
    await expect(runShareKey(adminDir, t.o)).rejects.toThrow(/machine admin key reencrypt/);
    expect(t.asked).toHaveLength(0);
    expect(t.passphrases()).toBe(0);
  });

  it('refuses on a machine that holds no admin key file', async () => {
    const t = options();
    await expect(runShareKey(dirOf('laptop'), t.o)).rejects.toThrow(/no admin key/);
  });

  it('with no admin relay token it still signs (the passphrase is asked), names the machine that cannot be dialled as offline and does NOT record it as holding a copy', async () => {
    forgetApprovals();
    rmSync(relayAdminFile(adminDir), { force: true });
    const t = options();
    const r = await runShareKey(adminDir, t.o);
    expect(t.passphrases()).toBe(1);
    expect(r.sent).toEqual([]);
    expect(r.distribution.report.offline?.map((o) => o.toName)).toEqual(['laptop']);
    expect(r.distribution.formatted.failed).toBe(false);
    expect(readCopyLedger(adminDir)).toEqual([]);
  });
});

describe('machine admin share-key: the confirmations and the passphrase', () => {
  it('asks y/N for EACH machine, naming it and its uuid, then the passphrase once', async () => {
    forgetApprovals();
    const t = options({ references: ['laptop', 'server'] });
    const r = await runShareKey(adminDir, t.o);
    expect(t.asked).toHaveLength(2);
    expect(t.asked[0]).toContain('laptop');
    expect(t.asked[0]).toContain(uuidOf('laptop'));
    expect(t.asked[1]).toContain('server');
    expect(t.asked.every((q) => /\[y\/N\]/.test(q))).toBe(true);
    expect(t.passphrases()).toBe(1);
    expect(r.sent.map((s) => s.name).sort()).toEqual(['laptop', 'server']);
  });

  it('a machine that is not confirmed gets nothing, and the others still go', async () => {
    forgetApprovals();
    const answers = ['n', 'y'];
    const t = options({ references: ['laptop', 'server'], ask: async (label) => (t.asked.push(label), answers.shift() as string) });
    const r = await runShareKey(adminDir, t.o);
    expect(inboxCopies('laptop')).toHaveLength(0);
    expect(inboxCopies('server')).toHaveLength(1);
    expect(r.declined).toEqual(['laptop']);
    expect(t.said.join('')).toMatch(/laptop.*not confirmed.*nothing was sent to it/s);
  });

  it('when nobody is confirmed nothing is signed, no passphrase is asked, and it says so', async () => {
    forgetApprovals();
    const t = options({ ask: async () => 'n' });
    await expect(runShareKey(adminDir, t.o)).rejects.toThrow(/nothing was sent/);
    expect(t.passphrases()).toBe(0);
  });

  it('a typed passphrase under 20 characters is refused after the unlock, with the fix, and nothing is sent', async () => {
    forgetApprovals();
    // The admin key of this machine is re-encrypted under a short (but valid) passphrase.
    const file = JSON.parse(readFileSync(adminKeyFile(adminDir), 'utf8')) as AdminKeyEnvelope;
    const short = 'a short phrase 77';
    const weak = reencryptAdminKeyForTest(file, admin.passphrase, short);
    writeFileSync(adminKeyFile(adminDir), `${JSON.stringify(weak, null, 2)}\n`);
    const t = options({ prompt: async () => short });
    await expect(runShareKey(adminDir, t.o)).rejects.toThrow(/at least 20.*machine admin key reencrypt.*Nothing was signed or sent/s);
    expect(inboxCopies('laptop')).toHaveLength(0);
  });

  it('a wrong passphrase fails loudly and sends nothing', async () => {
    forgetApprovals();
    const t = options({ prompt: async () => 'not the passphrase of this key' });
    await expect(runShareKey(adminDir, t.o)).rejects.toThrow(/wrong passphrase/);
    expect(inboxCopies('laptop')).toHaveLength(0);
    expect(readCopyLedger(adminDir)).toHaveLength(0);
  });
});

describe('machine admin share-key: what is delivered', () => {
  it('puts a sealed admin-key-copy document in the inbox of the machine, which opens it to the file of this machine, unchanged', async () => {
    forgetApprovals();
    const t = options();
    await runShareKey(adminDir, t.o);
    const [entry] = inboxCopies('laptop');
    expect(entry).toBeDefined();
    const file = JSON.parse(readFileSync(adminKeyFile(adminDir), 'utf8')) as AdminKeyEnvelope;
    const verified = openCopy('laptop', entry?.document);
    expect(verified).toMatchObject({ ok: true, kind: 'admin-key-copy', copy: { body: { to: uuidOf('laptop'), from: uuidOf('desktop'), adminKeyId: admin.adminKeyId, file } } });
    expect(entry?.id).toBe(adminKeyCopyDocumentId(uuidOf('laptop'), file));
    // The relay holds one sealed blob: not the file, its key or its salt.
    const text = JSON.stringify(entry?.document);
    expect(text).not.toContain(file.ciphertext);
    expect(text).not.toContain(file.kdf.salt);
  });

  it('records the copy in the ledger and in the audit lines (ids only), and prints what the other machine does next', async () => {
    forgetApprovals();
    const t = options();
    const r = await runShareKey(adminDir, t.o);
    expect(copyHolder(adminDir, uuidOf('laptop'))).toMatchObject({ name: 'laptop', via: 'share-key', adminKeyId: admin.adminKeyId });
    expect(t.audits).toEqual([{ event: 'admin-key-copy-sent', id: r.sent[0]?.id, to: uuidOf('laptop'), adminKeyId: admin.adminKeyId }]);
    const text = t.said.join('');
    expect(text).toContain('machine admin key accept');
    expect(text).toContain('laptop');
  });

  it('prints and logs no passphrase, no ciphertext, no salt', async () => {
    forgetApprovals();
    const t = options();
    await runShareKey(adminDir, t.o);
    const file = JSON.parse(readFileSync(adminKeyFile(adminDir), 'utf8')) as AdminKeyEnvelope;
    for (const text of [t.said.join(''), JSON.stringify(t.audits), readFileSync(copyLedgerFile(adminDir), 'utf8')]) {
      expect(text).not.toContain(admin.passphrase);
      expect(text).not.toContain(file.ciphertext);
      expect(text).not.toContain(file.kdf.salt);
    }
  });

  it('--resend sends again to a machine that already holds a record (same document id: the relay keeps one)', async () => {
    forgetApprovals();
    recordCopySent(adminDir, { uuid: uuidOf('laptop'), name: 'laptop', adminKeyId: admin.adminKeyId, at: 1, via: 'share-key' });
    const t = options({ resend: true });
    const r = await runShareKey(adminDir, t.o);
    expect(r.sent).toHaveLength(1);
    expect(inboxCopies('laptop')).toHaveLength(1);
  });

  it('a delivery that fails is reported loudly with the retry, and records nothing for that machine', async () => {
    forgetApprovals();
    relay.force(`/api/machines/${uuidOf('laptop')}/inbox`, 500, { error: 'the relay is broken' }, undefined, 'PUT');
    const t = options();
    const r = await runShareKey(adminDir, t.o);
    expect(r.distribution?.formatted.failed).toBe(true);
    expect(readCopyLedger(adminDir)).toHaveLength(0);
    expect(t.audits).toEqual([]);
    expect(r.distribution?.formatted.err).toMatch(/machine admin share-key --to laptop/);
  });
});

describe('machine admin share-key on the command line', () => {
  it('has no --all: it is an unknown option', async () => {
    const r = await cli(adminDir, ['admin', 'share-key', '--all']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/unknown option "--all"/);
  });

  it('needs --to', async () => {
    const r = await cli(adminDir, ['admin', 'share-key']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/usage: machine admin share-key --to <machine>\[,<machine>\.\.\.\]/);
  });

  it('with the file as it is (under the shared iteration count) it refuses and names the fix', async () => {
    forgetApprovals();
    const r = await cli(adminDir, ['admin', 'share-key', '--to', 'laptop'], pass, { ask: yes });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/machine admin key reencrypt/);
    expect(inboxCopies('laptop')).toHaveLength(0);
  });

  it('after the re-encryption it delivers to two machines named with --to, one passphrase, and the target can read it', async () => {
    forgetApprovals();
    const newPass = 'a much longer passphrase 4821 for sharing';
    const before = JSON.parse(readFileSync(adminKeyFile(adminDir), 'utf8')) as AdminKeyEnvelope;
    writeFileSync(adminKeyFile(adminDir), `${JSON.stringify(reencryptAdminKey(before, admin.passphrase, newPass), null, 2)}\n`);
    let typed = 0;
    const r = await cli(
      adminDir,
      ['admin', 'share-key', '--to', 'laptop,server'],
      async () => (typed++, newPass),
      { ask: yes },
    );
    expect(r.code, r.err).toBe(0);
    expect(typed).toBe(1);
    expect(inboxCopies('laptop')).toHaveLength(1);
    expect(inboxCopies('server')).toHaveLength(1);
    expect(r.out + r.err).not.toContain(newPass);
    expect(existsSync(join(adminDir, 'audit.log')) ? readFileSync(join(adminDir, 'audit.log'), 'utf8') : '').toContain('admin-key-copy-sent');
  });
});

describe('machine admin revoke and a copy of the admin key', () => {
  it('warns that the revoked machine keeps the file, names the remedy, and still revokes (no forced rotation)', async () => {
    const asked: string[] = [];
    const r = await cli(adminDir, ['admin', 'revoke', 'laptop'], pass, { ask: async (label) => (asked.push(label), 'y') });
    expect(r.code, r.err).toBe(0);
    const text = r.out + r.err;
    expect(text).toMatch(/\[warn\] laptop holds an encrypted copy of the admin key.*Revoking does not recall it/s);
    expect(text).toMatch(/re-initialize/);
    // The warning comes before the question, so the choice is informed.
    expect(text.indexOf('encrypted copy of the admin key')).toBeLessThan(text.indexOf('laptop revoked.'));
    expect(asked).toEqual(['  Revoke laptop? [y/N] ']);
  });

  it('says nothing about a copy for a machine that was never sent one', async () => {
    forgetApprovals();
    const r = await cli(adminDir, ['admin', 'revoke', 'laptop'], pass, { ask: yes });
    expect(r.code, r.err).toBe(0);
    expect(r.out + r.err).not.toMatch(/copy of the admin key/);
  });
});

// A short (valid) passphrase cannot be made with `reencryptAdminKey` (it refuses under 20 characters): the test builds the weak file the way `admin init` did.
import { encryptAdminKey, decryptAdminKey } from '@wadeck-app/machine-core';
function reencryptAdminKeyForTest(file: AdminKeyEnvelope, oldPassphrase: string, newPassphrase: string): AdminKeyEnvelope {
  return encryptAdminKey(decryptAdminKey(file, oldPassphrase), newPassphrase);
}

describe('machine admin share-key: the words (B3)', () => {
  it('one warning line before the questions, Signing... before the wait, then the delivery rows and one [ok] line per machine with the next step', async () => {
    forgetApprovals();
    const t = options();
    const r = await runShareKey(adminDir, t.o);
    const lines = t.said.join('').split('\n').filter((l) => l !== '');
    expect(lines[0]).toBe('Admin key copy for laptop: with its passphrase the file can sign for the whole network; a copy cannot be taken back');
    expect(lines[1]).toBe('Signing...');
    expect(lines.at(-1)).toBe(`[ok] copy delivered to "laptop": there, run \`machine admin key accept ${r.sent[0]?.id}\``);
    expect(t.said.join('')).not.toMatch(/KDF|PENDING|iterations|uuid/);
  });

  it('the file, the iterations and the pending rule are facts for the log', async () => {
    forgetApprovals();
    const details: string[] = [];
    const t = options({ detail: (x) => void details.push(x) });
    await runShareKey(adminDir, t.o);
    expect(details.join('\n')).toMatch(/KDF iterations.*PENDING until its owner runs `machine admin key accept`/s);
  });

  it('a wrong passphrase is asked again (the passphrase checked for strength is the one that opened the key), then the copy is sent', async () => {
    forgetApprovals();
    const typed = ['not the passphrase of this key', admin.passphrase];
    const t = options({ prompt: async () => typed.shift() as string });
    const r = await runShareKey(adminDir, t.o);
    expect(r.sent.map((s) => s.name)).toEqual(['laptop']);
    expect(t.said.join('')).toContain('Wrong passphrase, try again (2 left)\nSigning...\n');
  });
});
