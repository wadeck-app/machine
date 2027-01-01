import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildAdminKeyCopyDocument, decryptAdminKey, encryptAdminKey, generateSigningKeyPair, SHARED_COPY_ITERATIONS, type AdminKeyEnvelope } from '@wadeck-app/machine-core';
import { adminKeyFile, unlockAdminKey } from './admin.js';
import { recordCopySent } from './adminKeyCopyLedger.js';
import { addPendingCopy, readPendingStore } from './adminKeyPending.js';
import { runKeyMeasure } from './adminKeyCommand.js';
import { createDocumentApplier } from './documentApply.js';
import { readMachine } from './identity.js';
import { exportMachineInfo } from './network.js';
import { SECRETS_DIRNAME } from './paths.js';
import { cli, makeAdmin, ok, type TestAdmin } from './testing.js';
import { adminKeyCopyShortCode } from '@wadeck-app/machine-core';

const codeOf = adminKeyCopyShortCode;

// WP4 and WP7 of admin-key-distribution.md: `machine admin key` (list), `accept <id>`, `reject <id>`, `reencrypt`, `measure`. The receiving machine is `laptop`,
// the machine that holds the admin key is `desktop`. Nothing here loads the machine: the iteration count of the shared target is paid in ONE test.

let root: string;
let adminDir: string;
let laptop: string;
let admin: TestAdmin;
const now = () => Math.floor(Date.now() / 1000);
const SENDER = '33333333-3333-4333-8333-333333333333';

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-keycmd-'));
  adminDir = join(root, 'desktop');
  laptop = join(root, 'laptop');
  for (const dir of [adminDir, laptop]) {
    mkdirSync(dir);
    await ok(dir, ['init', '--name', dir === adminDir ? 'desktop' : 'laptop']);
  }
  admin = makeAdmin(adminDir);
  await ok(laptop, ['admin', 'pin', join(adminDir, 'admin.json')]);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const adminFile = (): AdminKeyEnvelope => JSON.parse(readFileSync(adminKeyFile(adminDir), 'utf8')) as AdminKeyEnvelope;

/** A copy that arrived through the real applier: pending on the laptop. Returns its id. */
async function arrive(file: AdminKeyEnvelope = adminFile()): Promise<string> {
  const key = await unlockAdminKey(adminDir, async () => admin.passphrase);
  const info = exportMachineInfo(laptop);
  const document = buildAdminKeyCopyDocument({ to: info.uuid, from: SENDER, file, issuedAt: now() - 5, expiresAt: now() + 1000, recipientIdentityPublicKey: info.identityPublicKey }, key.privateKeyPkcs8);
  const result = createDocumentApplier({ configDir: laptop, self: readMachine(laptop), now, audit: () => undefined })(document);
  if (result.status !== 'installed') {
    throw new Error(`the copy did not become pending: ${JSON.stringify(result)}`);
  }
  return document.body.id;
}

/** Scripted answers: the hidden prompt gets `typed` in order, the visible question gets `answers` in order. Records every label. */
function script(typed: string[], answers: string[] = ['y']) {
  const labels: string[] = [];
  const asked: string[] = [];
  return {
    labels,
    asked,
    prompt: async (label: string) => {
      labels.push(label);
      const next = typed.shift();
      if (next === undefined) {
        throw new Error(`unexpected passphrase prompt: ${label}`);
      }
      return next;
    },
    ask: async (label: string) => {
      asked.push(label);
      const next = answers.shift();
      if (next === undefined) {
        throw new Error(`unexpected question: ${label}`);
      }
      return next;
    },
  };
}

const auditLines = (dir: string): string => (existsSync(join(dir, 'audit.log')) ? readFileSync(join(dir, 'audit.log'), 'utf8') : '');

describe('machine admin key (list)', () => {
  it('says that nothing is waiting, and whether this machine holds the file', async () => {
    const r = await ok(laptop, ['admin', 'key']);
    expect(r.out).toMatch(/no admin key copy is waiting/);
    expect(r.out).toMatch(/admin key copy: absent/);
  });

  it('lists a waiting copy with its short code (not the id), sender, key id and iterations, never the file content', async () => {
    const id = await arrive();
    const r = await ok(laptop, ['admin', 'key']);
    expect(r.out).toContain(`  ${codeOf(id)}  from ${SENDER}`);
    expect(r.out).not.toContain(id);
    expect(r.out).toContain(SENDER);
    expect(r.out).toContain(admin.adminKeyId);
    expect(r.out).toContain('600000');
    expect(r.out).not.toContain(adminFile().ciphertext);
  });

  it('machine status warns while a copy waits, naming the short code and both commands, and stops warning once it is decided', async () => {
    const id = await arrive();
    const before = await ok(laptop, ['status']);
    expect(before.out).toContain(`[warn] an encrypted admin key copy is waiting on this machine (code ${codeOf(id)}, `);
    expect(before.out).toContain(`machine admin key accept ${codeOf(id)} to store it`);
    await ok(laptop, ['admin', 'key', 'reject', id]);
    expect((await ok(laptop, ['status'])).out).not.toContain('is waiting on this machine');
  });

  it('--json carries the same facts and no ciphertext', async () => {
    const id = await arrive();
    const r = await ok(laptop, ['admin', 'key', '--json']);
    const parsed = JSON.parse(r.out) as { pending: Array<{ id: string; code: string; adminKeyId: string; iterations: number }> };
    expect(parsed.pending).toMatchObject([{ id, code: codeOf(id), adminKeyId: admin.adminKeyId, iterations: 600_000 }]);
    expect(r.out).not.toContain(adminFile().ciphertext);
  });
});

describe('machine admin key accept', () => {
  it('writes the file (0600 in a 0700 folder) after y and a right passphrase, removes the pending copy, audits it', async () => {
    const id = await arrive();
    const s = script([admin.passphrase]);
    const r = await cli(laptop, ['admin', 'key', 'accept', id], s.prompt, { ask: s.ask });
    expect(r.code).toBe(0);
    expect(JSON.parse(readFileSync(adminKeyFile(laptop), 'utf8'))).toEqual(adminFile());
    if (process.platform !== 'win32') {
      expect(statSync(adminKeyFile(laptop)).mode & 0o777).toBe(0o600);
      expect(statSync(join(laptop, SECRETS_DIRNAME)).mode & 0o777).toBe(0o700);
    }
    expect(readPendingStore(laptop).pending).toHaveLength(0);
    expect(r.out).toMatch(/\[ok\] .*stored/);
    expect(r.out).toMatch(/passphrase.*opens it/i);
    expect(auditLines(laptop)).toContain('admin-key-copy-accepted');
    expect(auditLines(laptop)).toContain(id);
  });

  it('shows the sender, the key id and the iterations before it asks y/N', async () => {
    const id = await arrive();
    const s = script([admin.passphrase]);
    const r = await cli(laptop, ['admin', 'key', 'accept', id], s.prompt, { ask: s.ask });
    expect(r.out).toContain(SENDER);
    expect(r.out).toContain(admin.adminKeyId);
    expect(r.out).toContain('600000');
    expect(s.asked[0]).toMatch(/\[y\/N\]/);
  });

  it('a wrong passphrase fails loudly, keeps the copy pending and writes nothing', async () => {
    const id = await arrive();
    const s = script(['not the passphrase of this key']);
    const r = await cli(laptop, ['admin', 'key', 'accept', id], s.prompt, { ask: s.ask });
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/wrong passphrase/);
    expect(r.err).toMatch(/still waiting/);
    expect(existsSync(adminKeyFile(laptop))).toBe(false);
    expect(readPendingStore(laptop).pending).toHaveLength(1);
    expect(auditLines(laptop)).not.toContain('admin-key-copy-accepted');
    expect(r.out + r.err).not.toContain('not the passphrase of this key');
  });

  it('an empty answer skips the passphrase test: stored, with a [warn] that it was not tested, audited as untested', async () => {
    const id = await arrive();
    const s = script(['']);
    const r = await cli(laptop, ['admin', 'key', 'accept', id], s.prompt, { ask: s.ask });
    expect(r.code).toBe(0);
    expect(existsSync(adminKeyFile(laptop))).toBe(true);
    expect(r.out + r.err).toMatch(/\[warn\].*not tested/);
    expect(auditLines(laptop)).toMatch(/"tested":false/);
  });

  it('an answer other than y stores nothing and keeps the copy pending', async () => {
    const id = await arrive();
    const s = script([], ['n']);
    const r = await cli(laptop, ['admin', 'key', 'accept', id], s.prompt, { ask: s.ask });
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/not accepted.*nothing was stored/s);
    expect(existsSync(adminKeyFile(laptop))).toBe(false);
    expect(readPendingStore(laptop).pending).toHaveLength(1);
  });

  it('an unknown id names the codes that wait, with [fail] cause and Fix', async () => {
    const id = await arrive();
    const s = script([]);
    const r = await cli(laptop, ['admin', 'key', 'accept', 'zzzzzzzz'], s.prompt, { ask: s.ask });
    expect(r.code).toBe(1);
    expect(r.err).toContain(`[fail] no waiting copy matches "zzzzzzzz" (waiting: ${codeOf(id)})\nFix: `);
  });

  it('a unique prefix of the id is enough', async () => {
    const id = await arrive();
    const s = script(['']);
    const r = await cli(laptop, ['admin', 'key', 'accept', id.slice(0, 6)], s.prompt, { ask: s.ask });
    expect(r.code).toBe(0);
  });

  it('never overwrites: another file of the same key is kept, the copy stays pending, the fix is named', async () => {
    const id = await arrive();
    mkdirSync(join(laptop, SECRETS_DIRNAME), { recursive: true });
    const key = await unlockAdminKey(adminDir, async () => admin.passphrase);
    const other = encryptAdminKey({ publicKey: admin.adminPublicKey, privateKeyPkcs8: key.privateKeyPkcs8 }, 'another passphrase of this machine 12');
    writeFileSync(adminKeyFile(laptop), `${JSON.stringify(other, null, 2)}\n`);
    const s = script([], ['y']);
    const r = await cli(laptop, ['admin', 'key', 'accept', id], s.prompt, { ask: s.ask });
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/already holds.*other bytes.*KEPT/is);
    expect(JSON.parse(readFileSync(adminKeyFile(laptop), 'utf8'))).toEqual(other);
    expect(readPendingStore(laptop).pending).toHaveLength(1);
  });

  it('the same file already here: the copy is dropped, nothing is rewritten', async () => {
    const id = await arrive();
    mkdirSync(join(laptop, SECRETS_DIRNAME), { recursive: true });
    writeFileSync(adminKeyFile(laptop), `${JSON.stringify(adminFile(), null, 2)}\n`);
    const s = script([]);
    const r = await cli(laptop, ['admin', 'key', 'accept', id], s.prompt, { ask: s.ask });
    // The stderr is the message: this assertion failed once on the macOS CI of 30cc5f0 with a bare 'expected 2 to be 0' and no way to see why.
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/already holds exactly this file/);
    expect(readPendingStore(laptop).pending).toHaveLength(0);
  });

  it('a pending copy of ANOTHER key than the pinned one is refused at accept time (the pin may have changed), and kept', async () => {
    const foreign = encryptAdminKey(generateSigningKeyPair(), 'correct horse battery staple 7391');
    // Injected straight into the store: the applier would refuse it on arrival.
    addPendingCopy(laptop, { id: 'ForeignCopyId0000000000', from: SENDER, adminKeyId: 'other', receivedAt: now(), file: foreign }, now());
    const s = script([], ['y']);
    const r = await cli(laptop, ['admin', 'key', 'accept', 'ForeignCopyId0000000000'], s.prompt, { ask: s.ask });
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/another admin key.*another network/s);
    expect(existsSync(adminKeyFile(laptop))).toBe(false);
  });

  it('prints no ciphertext, salt or passphrase, in the output or the audit log', async () => {
    const id = await arrive();
    const s = script([admin.passphrase]);
    const r = await cli(laptop, ['admin', 'key', 'accept', id], s.prompt, { ask: s.ask });
    const file = adminFile();
    for (const text of [r.out, r.err, auditLines(laptop)]) {
      expect(text).not.toContain(file.ciphertext);
      expect(text).not.toContain(file.kdf.salt);
      expect(text).not.toContain(admin.passphrase);
    }
  });
});

describe('machine admin key reject', () => {
  it('removes the pending copy, leaves the key file alone, audits it', async () => {
    const id = await arrive();
    const r = await cli(laptop, ['admin', 'key', 'reject', id]);
    expect(r.code).toBe(0);
    expect(readPendingStore(laptop).pending).toHaveLength(0);
    expect(existsSync(adminKeyFile(laptop))).toBe(false);
    expect(r.out).toMatch(/\[ok\].*rejected/);
    expect(auditLines(laptop)).toContain('admin-key-copy-rejected');
  });

  // A copy id is random base64url: one in 4096 starts with "--" and must not be read as an option.
  it.each(['accept', 'reject'])('%s reads an id starting with "--" as an id, not as an option', async (action) => {
    await arrive();
    const r = await cli(laptop, ['admin', 'key', action, '--AbCdEfGh0123456789_-']);
    expect(r.err).not.toContain('unknown option');
    expect(r.code).toBe(1);
  });

  it('an unknown id is an error naming the codes that wait, and removes nothing', async () => {
    const id = await arrive();
    const r = await cli(laptop, ['admin', 'key', 'reject', 'zzzzzzzz']);
    expect(r.code).toBe(1);
    expect(r.err).toContain(codeOf(id));
    expect(readPendingStore(laptop).pending).toHaveLength(1);
  });

  it('with no id and nothing waiting: [fail] cause, Fix naming the sender command', async () => {
    const r = await cli(laptop, ['admin', 'key', 'reject']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/^\[fail\] no admin key copy is waiting on this machine\nFix: ask the sender to run `machine admin share-key --to laptop` on the machine that holds the admin key\n/);
  });

  it('the full 22-character id keeps working', async () => {
    const id = await arrive();
    expect((await cli(laptop, ['admin', 'key', 'reject', id])).code).toBe(0);
    expect(readPendingStore(laptop).pending).toHaveLength(0);
  });
});

describe('machine admin key reencrypt', () => {
  const NEW = 'a much longer passphrase 4821 for sharing';

  it('re-encrypts the file of this machine at the shared iteration count with the new passphrase, same key, 0600', async () => {
    const before = adminFile();
    const s = script([admin.passphrase, NEW, NEW]);
    const r = await cli(adminDir, ['admin', 'key', 'reencrypt'], s.prompt, { ask: s.ask });
    expect(r.code).toBe(0);
    const after = adminFile();
    expect(after.publicKey).toBe(before.publicKey);
    expect(after.kdf.iterations).toBe(SHARED_COPY_ITERATIONS);
    expect(decryptAdminKey(after, NEW).publicKey).toBe(before.publicKey);
    expect(() => decryptAdminKey(after, admin.passphrase)).toThrow(/wrong passphrase/);
    if (process.platform !== 'win32') {
      expect(statSync(adminKeyFile(adminDir)).mode & 0o777).toBe(0o600);
    }
    expect(r.out).toMatch(/\[ok\]/);
    expect(r.out + r.err).not.toContain(NEW);
    expect(r.out + r.err).not.toContain(admin.passphrase);
  });

  it('a wrong current passphrase fails loudly and leaves the file untouched', async () => {
    const before = readFileSync(adminKeyFile(adminDir), 'utf8');
    const s = script(['not the current passphrase at all', NEW, NEW]);
    const r = await cli(adminDir, ['admin', 'key', 'reencrypt'], s.prompt, { ask: s.ask });
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/wrong passphrase/);
    expect(readFileSync(adminKeyFile(adminDir), 'utf8')).toBe(before);
  });

  it('a new passphrase under 12 characters is refused three times, then it stops with the file untouched', async () => {
    const before = readFileSync(adminKeyFile(adminDir), 'utf8');
    const short = 'short one 1';
    const s = script([admin.passphrase, short, short, short]);
    const r = await cli(adminDir, ['admin', 'key', 'reencrypt'], s.prompt, { ask: s.ask });
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/at least 12/);
    expect(readFileSync(adminKeyFile(adminDir), 'utf8')).toBe(before);
    expect(r.out + r.err).not.toContain(short);
  });

  it('says the rule and the advice before the first prompt; a 12-character passphrase is accepted with one warning', async () => {
    const twelve = 'twelve chars!';
    const s = script([admin.passphrase, twelve, twelve]);
    const r = await cli(adminDir, ['admin', 'key', 'reencrypt'], s.prompt, { ask: s.ask });
    expect(r.code, r.err).toBe(0);
    expect(r.out.indexOf('Choose the new passphrase, or press Enter to keep the current one.')).toBeGreaterThan(-1);
    expect(r.out).toMatch(/\[warn\] this passphrase has 13 characters/);
    expect(decryptAdminKey(adminFile(), twelve).publicKey).toBe(adminFile().publicKey);
    expect(r.out + r.err).not.toContain(twelve);
  });

  it('Enter at the new passphrase keeps the current one: unchanged passphrase, shared iterations, no confirmation asked', async () => {
    const s = script([admin.passphrase, '']);
    const r = await cli(adminDir, ['admin', 'key', 'reencrypt'], s.prompt, { ask: s.ask });
    expect(r.code, r.err).toBe(0);
    expect(adminFile().kdf.iterations).toBe(SHARED_COPY_ITERATIONS);
    expect(decryptAdminKey(adminFile(), admin.passphrase).publicKey).toBe(adminFile().publicKey);
    expect(r.out).toContain('the passphrase is unchanged');
    expect(r.out).not.toContain('The old passphrase no longer opens');
    expect(r.out + r.err).not.toContain('Confirm new passphrase');
  });

  it('two different confirmations are refused with the file untouched', async () => {
    const before = readFileSync(adminKeyFile(adminDir), 'utf8');
    const s = script([admin.passphrase, NEW, `${NEW}x`, NEW, `${NEW}y`, NEW, `${NEW}z`]);
    const r = await cli(adminDir, ['admin', 'key', 'reencrypt'], s.prompt, { ask: s.ask });
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/do not match/);
    expect(readFileSync(adminKeyFile(adminDir), 'utf8')).toBe(before);
  });

  it('warns about the machines that already hold an OLDER copy: they keep the old passphrase and cost', async () => {
    recordCopySent(adminDir, { uuid: SENDER, name: 'thinkcentre', adminKeyId: admin.adminKeyId, at: now(), via: 'approval' });
    const s = script([admin.passphrase, NEW, NEW]);
    const r = await cli(adminDir, ['admin', 'key', 'reencrypt'], s.prompt, { ask: s.ask });
    expect(r.code).toBe(0);
    expect(r.out + r.err).toMatch(/\[warn\].*thinkcentre.*older copy/s);
  });

  it('refuses on a machine that holds no key file, naming the fix', async () => {
    const r = await cli(laptop, ['admin', 'key', 'reencrypt'], script([]).prompt);
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/no encrypted admin key/);
  });
});

describe('machine admin key measure', () => {
  it('times ONE unlock, prints the time and the iterations, and says the shared target is not fixed', async () => {
    const lines: string[] = [];
    let calls = 0;
    // 250 ms between the two readings of the clock.
    const clock = () => (calls++ === 0 ? 1000 : 1250);
    const result = await runKeyMeasure(adminDir, { prompt: async () => admin.passphrase, say: (t) => void lines.push(t), clock });
    expect(result).toMatchObject({ iterations: 600_000, milliseconds: 250 });
    const text = lines.join('');
    expect(text).toContain('250 ms');
    expect(text).toContain('600000');
    expect(text).toMatch(/SHARED_COPY_ITERATIONS/);
    expect(text).toMatch(/not fixed/i);
    expect(calls).toBe(2);
  });

  it('a wrong passphrase fails loudly: no time is printed for a failed unlock', async () => {
    await expect(runKeyMeasure(adminDir, { prompt: async () => 'not the passphrase of this key', say: () => undefined, clock: () => 0 })).rejects.toThrow(/wrong passphrase/);
  });

  it('works from the command line too', async () => {
    const s = script([admin.passphrase]);
    const r = await cli(adminDir, ['admin', 'key', 'measure'], s.prompt, { ask: s.ask });
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/one unlock took \d+ ms/);
  });
});

describe('usage', () => {
  it('an unknown action is a usage error naming the actions', async () => {
    const r = await cli(laptop, ['admin', 'key', 'frobnicate', '--verbose']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/\[fail\] unknown action "frobnicate" for `machine admin key`\.\nFix: machine admin key list\n/);
    // The list of the actions is in the log, shown with --verbose.
    expect(r.err).toMatch(/\[detail\].*accept.*reject.*reencrypt.*measure/s);
  });
});
