import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { adminKeyCopyDocumentId, checkSharedPassphrase, decryptAdminKey, encryptAdminKey, newCandidacyRandom, reencryptAdminKey, SHARED_COPY_ITERATIONS, verifyInboxDocument, type AdminKeyEnvelope, type Json } from '@wadeck-app/machine-core';
import { adminKeyFile } from './admin.js';
import { PASSPHRASE_EXAMPLE } from './adminKeyCommand.js';
import { copyHolder, copyLedgerFile, readCopyLedger, recordCopySent } from './adminKeyCopyLedger.js';
import { runShareKey, shareKeyFailed, shareKeyJson, ShareKeyRefusal, type ShareKeyOptions } from './adminShareKey.js';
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
  if (result.code !== 0) {
    throw new Error(`approve ${name} failed: ${result.err}`);
  }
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

  it('a file at the cost with a passphrase under 20 characters is SENT, with one loud warning (no refusal)', async () => {
    forgetApprovals();
    const file = JSON.parse(readFileSync(adminKeyFile(adminDir), 'utf8')) as AdminKeyEnvelope;
    const short = 'a short phrase 77';
    writeFileSync(adminKeyFile(adminDir), `${JSON.stringify(reencryptAdminKeyForTest(file, admin.passphrase, short), null, 2)}\n`);
    const t = options({ prompt: async () => short });
    const r = await runShareKey(adminDir, t.o);
    expect(r.sent.map((x) => x.name)).toEqual(['laptop']);
    const text = t.said.join('');
    expect(text).toContain(
      '[warn] this passphrase has 17 characters: anyone who steals one copy of the file can guess it offline, and the iteration count only slows that down. 20 or more characters, or a generated passphrase (`machine admin init --generate` makes one), is much safer\n',
    );
    expect(text).not.toContain(short);
    expect(inboxCopies('laptop')).toHaveLength(1);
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
    expect(r.err).toMatch(/^\[fail\] `machine admin share-key` needs --to\.\nFix: machine admin share-key --to <machine>\[,<machine>\.\.\.\]\n/);
  });

  it('with the file as it is (under the shared iteration count) and the re-encryption declined, it ends as [fail] cause + Fix (exit 1) with the file untouched', async () => {
    forgetApprovals();
    const before = readFileSync(adminKeyFile(adminDir), 'utf8');
    const answers = ['y', 'n'];
    const r = await cli(adminDir, ['admin', 'share-key', '--to', 'laptop'], pass, { ask: async () => answers.shift() as string });
    expect(r.code).toBe(1);
    expect(readFileSync(adminKeyFile(adminDir), 'utf8')).toBe(before);
    expect(r.err).toMatch(/^\[fail\] .*\nFix: .*machine admin key reencrypt/m);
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
    expect(text).toMatch(/\[warn\] laptop holds an encrypted copy of the admin key.*revoking does not recall it/s);
    expect(text).toMatch(/re-initialize/);
    // The warning comes before the question, so the choice is informed.
    expect(text.indexOf('encrypted copy of the admin key')).toBeLessThan(text.indexOf('laptop revoked.'));
    expect(asked).toEqual(['Revoke laptop? [y/N] ']);
  });

  it('says nothing about a copy for a machine that was never sent one', async () => {
    forgetApprovals();
    const r = await cli(adminDir, ['admin', 'revoke', 'laptop'], pass, { ask: yes });
    expect(r.code, r.err).toBe(0);
    expect(r.out + r.err).not.toMatch(/copy of the admin key/);
  });
});

// A short (valid) passphrase cannot be made with `reencryptAdminKey` (it refuses under 20 characters): the test builds the weak file the way `admin init` did.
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
    // Nothing answered directly: the copy is only LEFT at the relay, and the line says so (never "delivered"); the target cannot be woken here (no wake setup).
    expect(lines.at(-1)).toBe(`[ok] copy left for "laptop" at the relay: it installs when laptop is back (\`machine wake laptop\` wakes it now), then run \`machine admin key accept ${r.sent[0]?.code}\` there`);
    expect(r.sent[0]?.delivery).toBe('left-at-relay');
    // MACH-160: the person reads and types a code with letters and digits only; the wire id stays in `id`.
    expect(r.sent[0]?.code).toMatch(/^[a-z2-7]{10}$/);
    expect(t.said.join('')).not.toMatch(/KDF|PENDING|iterations|uuid|delivered/);
  });

  it('a copy the target acknowledged over the direct channel is delivered: the only case the [ok] line says so', async () => {
    forgetApprovals();
    const t = options({ direct: async () => ({ ok: true, outcome: 'installed', ms: 100 }) });
    const r = await runShareKey(adminDir, t.o);
    const lines = t.said.join('').split('\n').filter((l) => l !== '');
    expect(lines.at(-1)).toBe(`[ok] copy delivered to "laptop": there, run \`machine admin key accept ${r.sent[0]?.code}\``);
    expect(r.sent[0]?.delivery).toBe('delivered');
    expect(inboxCopies('laptop')).toHaveLength(0);
  });

  it('a target that answered and refused is never "[ok]": it is refused, not sent and not recorded (MACH-159)', async () => {
    forgetApprovals();
    const t = options({ direct: async () => ({ ok: false, code: 'refused', cause: 'laptop refused the document (unverified): if laptop runs an older build, run `machine cli update` there; otherwise it was altered or signed by another key', ms: 100, refusal: { reason: 'unverified', message: 'x' } }) });
    const r = await runShareKey(adminDir, t.o);
    expect(t.said.join('')).not.toContain('[ok]');
    expect(r.sent).toEqual([]);
    expect(r.refused.map((x) => x.name)).toEqual(['laptop']);
    expect(copyHolder(adminDir, uuidOf('laptop'))).toBeUndefined();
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

describe('machine admin share-key: a file under the shared cost is re-encrypted by the same command (MACH-138)', () => {
  const NEW = 'a much longer passphrase 4821 for sharing';
  const FLOOR = 700_000;

  /** Everything the command says and every prompt label, in order: what comes BEFORE what is the point. */
  function script(typed: string[], answers: string[] = ['y', 'y'], clockReadings: number[] = [1000, 1250]) {
    const events: string[] = [];
    const queue = [...typed];
    const replies = [...answers];
    const readings = [...clockReadings];
    const t = options({
      minIterations: FLOOR,
      prompt: async (label) => (events.push(`PROMPT ${label}`), queue.shift() as string),
      ask: async (label) => (events.push(`ASK ${label}`), replies.shift() as string),
      say: (x) => void events.push(`SAY ${x}`),
      clock: () => readings.shift() as number,
    });
    return { ...t, events, left: () => queue.length };
  }
  const fileNow = () => JSON.parse(readFileSync(adminKeyFile(adminDir), 'utf8')) as AdminKeyEnvelope;

  it('the example phrase of the rule is itself a valid shared passphrase', () => {
    expect(checkSharedPassphrase(PASSPHRASE_EXAMPLE)).toEqual({ ok: true });
  });

  it('one command: explains in a few lines why and what changes, shows the cost, asks y/N, re-encrypts, shares, and types the new passphrase once', async () => {
    forgetApprovals();
    const before = fileNow();
    const t = script([admin.passphrase, NEW, NEW]);
    const r = await runShareKey(adminDir, t.o);
    expect(r.sent.map((s) => s.name)).toEqual(['laptop']);
    // The file now holds the floor, the same key, the new passphrase only.
    const after = fileNow();
    expect(after.kdf.iterations).toBe(FLOOR);
    expect(after.publicKey).toBe(before.publicKey);
    expect(decryptAdminKey(after, NEW).publicKey).toBe(before.publicKey);
    expect(() => decryptAdminKey(after, admin.passphrase)).toThrow(/wrong passphrase/);
    // The copy that left is the NEW file.
    const [entry] = inboxCopies('laptop');
    expect(openCopy('laptop', entry?.document)).toMatchObject({ ok: true, copy: { body: { file: after } } });
    // Three prompts only (current, new, confirm): the signing reuses the new passphrase held in memory.
    expect(t.left()).toBe(0);
    expect(t.passphrases()).toBe(0);
    const text = t.events.join('');
    expect(text).not.toContain(NEW);
    expect(text).not.toContain(admin.passphrase);
  });

  it('says why, what changes and the cost BEFORE the y/N, and the passphrase rule and advice with an example BEFORE the first new-passphrase prompt', async () => {
    forgetApprovals();
    const t = script([admin.passphrase, NEW, NEW]);
    await runShareKey(adminDir, t.o);
    const e = t.events;
    const index = (needle: string) => e.findIndex((x) => x.includes(needle));
    const why = index('A copy of the admin key file leaves this machine for good');
    const cost = index('about 250 ms');
    const reAsk = index('ASK Re-encrypt the admin key file now and continue? [y/N] ');
    const rule = index('Choose the new passphrase');
    const firstNew = index('PROMPT New admin passphrase');
    expect(why).toBeGreaterThan(-1);
    expect(cost).toBeGreaterThan(why);
    expect(reAsk).toBeGreaterThan(cost);
    expect(rule).toBeGreaterThan(-1);
    expect(firstNew).toBeGreaterThan(rule);
    expect(e[rule]).toBe(
      `SAY Choose the new passphrase, or press Enter to keep the current one. The minimum is 12 characters; 20 or more, or a generated one, is advised for a file that is copied (a stolen copy can be guessed offline). A sentence of unrelated words and a number works well, for example "${PASSPHRASE_EXAMPLE}" (do not use this one).\n\n`,
    );
    expect(e[why]).toBe(
      'SAY This admin key file uses 600000 KDF iterations and a copy needs 700000: a stolen copy can be guessed offline, with no limit on the attempts, so a copy leaves only with the stronger protection.\n' +
        'A copy of the admin key file leaves this machine for good. Re-encrypting replaces the file of THIS machine: if you choose a new passphrase, the current one no longer opens it; you may also keep the current one. Copies already sent are not changed.\n\n',
    );
    expect(e[cost]).toBe('SAY Unlocking this key takes about 250 ms now and would take about 292 ms at 700000 iterations (an estimate, measured once on this machine).\n');
  });

  it('a wrong current passphrase is asked again with the same message as every unlock', async () => {
    forgetApprovals();
    const t = script(['not the passphrase of this key', admin.passphrase, NEW, NEW]);
    await runShareKey(adminDir, t.o);
    expect(t.events.join('')).toContain('SAY Wrong passphrase, try again (2 left)\n');
    expect(fileNow().kdf.iterations).toBe(FLOOR);
  });

  it('declined (N): [fail] material is cause + Fix, the file is untouched and nothing is sent', async () => {
    forgetApprovals();
    const before = readFileSync(adminKeyFile(adminDir), 'utf8');
    const t = script([admin.passphrase], ['y', 'n']);
    const refusal = (await runShareKey(adminDir, t.o).catch((x: unknown) => x)) as ShareKeyRefusal;
    expect(refusal).toBeInstanceOf(ShareKeyRefusal);
    expect(refusal.message).toBe('the admin key file was not re-encrypted, so it cannot be copied: its cost (600000 KDF iterations) is under the 700000 a copy needs. Nothing was signed or sent');
    expect(refusal.fix).toBe('run `machine admin share-key --to laptop` again and answer y, or run `machine admin key reencrypt` first');
    expect(readFileSync(adminKeyFile(adminDir), 'utf8')).toBe(before);
    expect(inboxCopies('laptop')).toHaveLength(0);
  });

  it('without a terminal for the y/N: [fail] cause + Fix naming a terminal window, the file untouched', async () => {
    forgetApprovals();
    const before = readFileSync(adminKeyFile(adminDir), 'utf8');
    let asks = 0;
    const t = script([admin.passphrase]);
    t.o.ask = async () => {
      if (asks++ === 0) {
        return 'y';
      }
      throw new Error('no terminal');
    };
    const refusal = (await runShareKey(adminDir, t.o).catch((x: unknown) => x)) as ShareKeyRefusal;
    expect(refusal).toBeInstanceOf(ShareKeyRefusal);
    expect(refusal.message).toBe('no terminal to confirm the re-encryption of the admin key file. Nothing was signed or sent');
    expect(refusal.fix).toBe('run `machine admin share-key --to laptop` in a terminal window');
    expect(readFileSync(adminKeyFile(adminDir), 'utf8')).toBe(before);
  });

  it('a new passphrase under the general minimum (12) ends as [fail] with the file untouched and no passphrase printed', async () => {
    forgetApprovals();
    const before = readFileSync(adminKeyFile(adminDir), 'utf8');
    const short = 'short one 1';
    const t = script([admin.passphrase, short, short, short]);
    const refusal = (await runShareKey(adminDir, t.o).catch((x: unknown) => x)) as ShareKeyRefusal;
    expect(refusal).toBeInstanceOf(ShareKeyRefusal);
    expect(refusal.message).toMatch(/at least 12 characters.*The file was not changed/s);
    expect(refusal.fix).toBe('run `machine admin share-key --to laptop` again and type a new passphrase of at least 12 characters, or press Enter to keep the current one');
    expect(readFileSync(adminKeyFile(adminDir), 'utf8')).toBe(before);
    expect(t.events.join('')).not.toContain(short);
  });

  it('Enter keeps the current passphrase: one prompt less, the file is re-encrypted at the floor, the current passphrase still opens it and nothing claims otherwise', async () => {
    forgetApprovals();
    const t = script([admin.passphrase, '']);
    const r = await runShareKey(adminDir, t.o);
    expect(r.sent.map((x) => x.name)).toEqual(['laptop']);
    expect(t.left()).toBe(0);
    expect(fileNow().kdf.iterations).toBe(FLOOR);
    expect(decryptAdminKey(fileNow(), admin.passphrase).publicKey).toBe(admin.adminPublicKey);
    const text = t.events.join('');
    expect(text).toMatch(/SAY \[ok\] .* re-encrypted: 700000 KDF iterations, the passphrase is unchanged\n/);
    expect(text).not.toContain('The old passphrase no longer opens');
    expect(text).not.toContain('Confirm new passphrase');
    expect(text).not.toContain(admin.passphrase);
  });

  it('a 12-character new passphrase is accepted with the one warning, said once, and the copy is sent', async () => {
    forgetApprovals();
    const twelve = 'twelve chars!';
    const t = script([admin.passphrase, twelve, twelve]);
    const r = await runShareKey(adminDir, t.o);
    expect(r.sent).toHaveLength(1);
    const text = t.events.join('');
    const warnings = text.match(/\[warn\] this passphrase has 13 characters/g) ?? [];
    expect(warnings).toHaveLength(1);
    expect(decryptAdminKey(fileNow(), twelve).publicKey).toBe(admin.adminPublicKey);
    expect(text).not.toContain(twelve);
  });

  it('a file already at the floor is not offered anything: the existing flow, no re-encryption text', async () => {
    forgetApprovals();
    const t = script([admin.passphrase], ['y']);
    t.o.minIterations = 600_000;
    await runShareKey(adminDir, t.o);
    expect(t.events.join('')).not.toMatch(/re-encrypt|Re-encrypt/);
  });
});

describe('machine admin share-key: every refusal is cause + Fix (MACH-138)', () => {
  it('the usual refusals carry a fix', async () => {
    forgetApprovals();
    const cases: Array<[Partial<ShareKeyOptions>, RegExp, RegExp]> = [
      [{ references: [] }, /--to/, /machine admin share-key --to <machine>/],
      [{ references: ['laptop', 'laptop'] }, /named twice/, /once/],
      [{ references: ['desktop'] }, /this machine/, /another machine/],
      [{ ask: async () => 'n' }, /nothing was sent/, /machine admin share-key --to laptop/],
    ];
    for (const [over, cause, fix] of cases) {
      const refusal = (await runShareKey(adminDir, options(over).o).catch((x: unknown) => x)) as ShareKeyRefusal;
      expect(refusal).toBeInstanceOf(ShareKeyRefusal);
      expect(refusal.message).toMatch(cause);
      expect(refusal.fix).toMatch(fix);
    }
  });
});

describe('machine admin share-key: machines that already hold a copy are skipped, not fatal (MACH-154)', () => {
  const holdLaptop = () => {
    forgetApprovals();
    recordCopySent(adminDir, { uuid: uuidOf('laptop'), name: 'laptop', adminKeyId: admin.adminKeyId, at: nowSeconds() - 600, via: 'approval' });
  };

  it('some already hold one: ONE [warn] line each, the others are asked, signed and sent, and the summary names both groups', async () => {
    holdLaptop();
    const t = options({ references: ['laptop', 'server'] });
    const r = await runShareKey(adminDir, t.o);
    const said = t.said.join('');
    expect(said).toMatch(/^\[warn\] "laptop" already has a copy \(sent 10 min ago at (?:\d{4}-\d\d-\d\d )?\d\d:\d\d, via its approval\): skipped; --resend sends it again\n/);
    expect(said.match(/already has a copy/g)).toHaveLength(1);
    expect(t.asked).toHaveLength(1);
    expect(t.asked[0]).toContain('server');
    expect(t.passphrases()).toBe(1);
    expect(inboxCopies('laptop')).toHaveLength(0);
    expect(inboxCopies('server')).toHaveLength(1);
    expect(r.sent.map((s) => s.name)).toEqual(['server']);
    expect(r.skipped).toEqual(['laptop']);
    expect(said).toContain('Summary: copy sent to "server"; skipped, already had a copy: "laptop"\n');
    expect(said).not.toMatch(/Z\b/);
  });

  it('the fix of a later failure names only the machines that were not skipped', async () => {
    holdLaptop();
    const refusal = (await runShareKey(adminDir, options({ references: ['laptop', 'server'], ask: async () => 'n' }).o).catch((x: unknown) => x)) as ShareKeyRefusal;
    expect(refusal.fix).toBe('run `machine admin share-key --to server` again and answer y for the machine to send to');
  });

  it('all of them hold one: [fail] listing them with --resend, nothing asked or signed', async () => {
    forgetApprovals();
    recordCopySent(adminDir, { uuid: uuidOf('laptop'), name: 'laptop', adminKeyId: admin.adminKeyId, at: nowSeconds() - 600, via: 'approval' });
    recordCopySent(adminDir, { uuid: uuidOf('server'), name: 'server', adminKeyId: admin.adminKeyId, at: nowSeconds() - 7200, via: 'share-key' });
    const t = options({ references: ['laptop', 'server'] });
    const refusal = (await runShareKey(adminDir, t.o).catch((x: unknown) => x)) as ShareKeyRefusal;
    expect(refusal).toBeInstanceOf(ShareKeyRefusal);
    expect(refusal.message).toMatch(/^every named machine already received a copy of the admin key: "laptop" \(sent 10 min ago at (?:\d{4}-\d\d-\d\d )?\d\d:\d\d, via its approval\), "server" \(sent 2 h ago at (?:\d{4}-\d\d-\d\d )?\d\d:\d\d, via share-key\)\. Nothing was sent\. A copy cannot be taken back; if it was rejected, lost or the machine was reinstalled, send it again with --resend$/);
    expect(refusal.fix).toBe('machine admin share-key --to laptop,server --resend');
    expect(t.asked).toHaveLength(0);
    expect(t.passphrases()).toBe(0);
  });

  it('one machine named and it holds one: [fail] with the single-machine wording and --resend for it only', async () => {
    holdLaptop();
    const refusal = (await runShareKey(adminDir, options().o).catch((x: unknown) => x)) as ShareKeyRefusal;
    expect(refusal.message).toMatch(/^"laptop" already received a copy of the admin key \(sent 10 min ago at (?:\d{4}-\d\d-\d\d )?\d\d:\d\d, via its approval\): nothing was sent\. A copy cannot be taken back; if it was rejected, lost or the machine was reinstalled, send it again with --resend$/);
    expect(refusal.fix).toBe('machine admin share-key --to laptop --resend');
  });

  it('--resend skips nobody and warns about nobody', async () => {
    holdLaptop();
    const t = options({ references: ['laptop', 'server'], resend: true });
    const r = await runShareKey(adminDir, t.o);
    expect(r.skipped).toEqual([]);
    expect(r.sent.map((s) => s.name).sort()).toEqual(['laptop', 'server']);
    expect(t.said.join('')).not.toContain('already has a copy');
    expect(t.said.join('')).not.toContain('Summary:');
  });

  it('on the command line the skip is a [warn] and the exit code stays 0', async () => {
    holdLaptop();
    const newPass = 'a much longer passphrase 4821 for sharing';
    const before = JSON.parse(readFileSync(adminKeyFile(adminDir), 'utf8')) as AdminKeyEnvelope;
    writeFileSync(adminKeyFile(adminDir), `${JSON.stringify(reencryptAdminKey(before, admin.passphrase, newPass), null, 2)}\n`);
    const r = await cli(adminDir, ['admin', 'share-key', '--to', 'laptop,server'], async () => newPass, { ask: yes });
    expect(r.code, r.err).toBe(0);
    expect(r.out + r.err).toMatch(/\[warn\] "laptop" already has a copy/);
    expect(inboxCopies('server')).toHaveLength(1);
    expect(inboxCopies('laptop')).toHaveLength(0);
  });
});

describe('machine admin share-key: a target that refuses the copy is told per machine (MACH-159)', () => {
  const FILE_EXISTS =
    'admin key copy refused (file-exists): this machine already holds an encrypted admin key file with other bytes than this copy; it was KEPT and the copy was not stored. A copy never overwrites: move it away (C:\\cfg\\admin-key.json) if you want this one, then ask the sender to send it again (machine admin share-key --to <this machine> --resend)';
  const refuseWith = (message: string) => async () => ({ ok: false as const, code: 'refused' as const, cause: `laptop refused the document (install-refused): ${message}`, ms: 100, refusal: { reason: 'install-refused', message } });
  const lines = (t: ReturnType<typeof options>) => t.said.join('').split('\n').filter((l) => l !== '');

  it('the only target refuses: [fail] with the target reason as cause, Fix adapted to the sender, summary, no [ok], nothing recorded', async () => {
    forgetApprovals();
    const t = options({ direct: refuseWith(FILE_EXISTS) });
    const r = await runShareKey(adminDir, t.o);
    const out = lines(t);
    expect(out.slice(-3)).toEqual([
      '[fail] "laptop" refused the copy (install-refused): admin key copy refused (file-exists): "laptop" already holds an encrypted admin key file with other bytes than this copy; it was KEPT and the copy was not stored. A copy never overwrites',
      'Fix: on "laptop" move it away (C:\\cfg\\admin-key.json) if you want this one, then run `machine admin share-key --to laptop --resend` here',
      'Summary: 0 delivered, 0 left at the relay, 1 refused',
    ]);
    expect(t.said.join('')).not.toContain('[ok]');
    expect(t.said.join('')).not.toContain('left at the relay: it installs');
    expect(r.sent).toEqual([]);
    expect(r.refused).toEqual([{ uuid: uuidOf('laptop'), name: 'laptop', reason: 'install-refused', message: FILE_EXISTS }]);
    expect(copyHolder(adminDir, uuidOf('laptop'))).toBeUndefined();
    expect(t.audits).toEqual([]);
  });

  it('one refuses and one accepts: [warn] for the refusal, [ok] only for the accepted one, summary counts both', async () => {
    forgetApprovals();
    const t = options({
      references: ['laptop', 'server'],
      direct: async (to, doc) => (to.name === 'laptop' ? refuseWith(FILE_EXISTS)() : { ok: true, outcome: 'installed', ms: 100 }),
    });
    const r = await runShareKey(adminDir, t.o);
    const out = lines(t);
    expect(out.filter((l) => l.startsWith('[warn] "laptop" refused'))).toHaveLength(1);
    expect(out.some((l) => l.startsWith('[fail]'))).toBe(false);
    expect(out.filter((l) => l.startsWith('[ok]'))).toEqual([`[ok] copy delivered to "server": there, run \`machine admin key accept ${r.sent[0]?.code}\``]);
    expect(out.at(-1)).toBe('Summary: 1 delivered, 0 left at the relay, 1 refused');
    expect(r.sent.map((s) => s.name)).toEqual(['server']);
    expect(r.refused.map((x) => x.name)).toEqual(['laptop']);
  });

  it('a refusal without the advice shape keeps the target words as cause and gets a generic Fix naming the retry', async () => {
    forgetApprovals();
    const t = options({ direct: refuseWith('policy refused (rollback): older') });
    await runShareKey(adminDir, t.o);
    const out = lines(t);
    expect(out.slice(-3, -1)).toEqual([
      '[fail] "laptop" refused the copy (install-refused): policy refused (rollback): older',
      'Fix: fix the cause on "laptop" (see `machine requests` or the activity log there), then run `machine admin share-key --to laptop`',
    ]);
  });

  it('a target that was only left at the relay still counts as left, next to a refused one', async () => {
    forgetApprovals();
    const t = options({ references: ['laptop', 'server'], direct: async (to) => (to.name === 'laptop' ? refuseWith(FILE_EXISTS)() : { ok: false, code: 'unreachable', cause: 'down', ms: 1 }) });
    const r = await runShareKey(adminDir, t.o);
    expect(lines(t).at(-1)).toBe('Summary: 0 delivered, 1 left at the relay, 1 refused');
    expect(r.sent.map((s) => s.delivery)).toEqual(['left-at-relay']);
  });

  it('the command fails (exit 1) only when a refusal left no target accepted; --json carries refused with the reason', async () => {
    forgetApprovals();
    const none = await runShareKey(adminDir, options({ direct: refuseWith(FILE_EXISTS) }).o);
    expect(shareKeyFailed(none)).toBe(true);
    expect(JSON.parse(JSON.stringify(shareKeyJson(none)))).toMatchObject({ sent: [], refused: [{ name: 'laptop', reason: 'install-refused', message: FILE_EXISTS }] });
    forgetApprovals();
    const some = await runShareKey(adminDir, options({ references: ['laptop', 'server'], direct: async (to) => (to.name === 'laptop' ? refuseWith(FILE_EXISTS)() : { ok: true, outcome: 'installed', ms: 1 }) }).o);
    expect(shareKeyFailed(some)).toBe(false);
    forgetApprovals();
    const plain = await runShareKey(adminDir, options().o);
    expect(shareKeyFailed(plain)).toBe(false);
    expect(shareKeyJson(plain)).toMatchObject({ refused: [] });
  });
});
