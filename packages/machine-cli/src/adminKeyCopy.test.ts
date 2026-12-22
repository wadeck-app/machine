import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { adminKeyCopyShortCode, encryptAdminKey, generateSigningKeyPair, type AdminKeyEnvelope } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { adminInit, adminKeyFile, pinAdminKey, readAdminPin } from './admin.js';
import { adminKeyCopyStatus, adminKeyFileForApproval, describeCopyOutcome, pendingCopyLines, storeAdminKeyCopy } from './adminKeyCopy.js';
import { addPendingCopy, pendingStoreFile } from './adminKeyPending.js';
import { SECRETS_DIRNAME } from './paths.js';

// WP2 of admin-key-distribution.md: the CLI side of an admin key copy carried by an approval. The core checks are in machine-core (adminKeyCopy.test.ts).

let root: string;
let admin: string;
let target: string;
let envelope: AdminKeyEnvelope;

const readEnvelope = (dir: string): AdminKeyEnvelope => JSON.parse(readFileSync(adminKeyFile(dir), 'utf8')) as AdminKeyEnvelope;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'machine-keycopy-'));
  admin = join(root, 'admin');
  target = join(root, 'target');
  mkdirSync(admin);
  mkdirSync(target);
  adminInit(admin, 'correct horse battery staple 7391');
  envelope = readEnvelope(admin);
  pinAdminKey(target, join(admin, 'admin.json'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('adminKeyFileForApproval: what the approver puts in the approval', () => {
  it('the envelope of its own file, as it is', () => {
    expect(adminKeyFileForApproval(admin, readAdminPin(admin))).toEqual(envelope);
  });

  it('undefined when this machine has no file (it approves as before and says the candidate gets no copy)', () => {
    expect(adminKeyFileForApproval(target, readAdminPin(target))).toBeUndefined();
  });

  it('a damaged own file stops the approval with the file name and the fix, before anything is signed', () => {
    writeFileSync(adminKeyFile(admin), '{ nope');
    expect(() => adminKeyFileForApproval(admin, readAdminPin(admin))).toThrow(/admin\.key\.json.*not valid JSON/s);
  });

  it('a file of another key than the pinned one is refused (it would be sent to a machine that pins this key)', () => {
    const other = generateSigningKeyPair();
    writeFileSync(adminKeyFile(admin), JSON.stringify(encryptAdminKey(other, 'correct horse battery staple 7391')));
    expect(() => adminKeyFileForApproval(admin, readAdminPin(admin))).toThrow(/another admin key.*another network/s);
  });
});

describe('storeAdminKeyCopy: only when this machine has none, never overwriting', () => {
  it('writes <configDir>/_secrets_/admin.key.json, 0600 in a 0700 folder, with the content of the envelope', () => {
    const outcome = storeAdminKeyCopy(target, envelope, readAdminPin(target));
    expect(outcome).toEqual({ kind: 'stored' });
    expect(readEnvelope(target)).toEqual(envelope);
    if (process.platform !== 'win32') {
      expect(statSync(adminKeyFile(target)).mode & 0o777).toBe(0o600);
      expect(statSync(join(target, SECRETS_DIRNAME)).mode & 0o777).toBe(0o700);
    }
    // No temporary file is left behind.
    expect(readdirSync(join(target, SECRETS_DIRNAME))).toEqual(['admin.key.json']);
  });

  it('twice: the second time is a no-op that says so (join --resume after a crash)', () => {
    storeAdminKeyCopy(target, envelope, readAdminPin(target));
    const before = readFileSync(adminKeyFile(target), 'utf8');
    expect(storeAdminKeyCopy(target, envelope, readAdminPin(target))).toEqual({ kind: 'already-here' });
    expect(readFileSync(adminKeyFile(target), 'utf8')).toBe(before);
  });

  it('an existing file with the same key and other bytes is kept (a [warn] says so)', () => {
    // Same admin key, encrypted again with another passphrase: another file for the same public key is not ours to replace.
    mkdirSync(join(target, SECRETS_DIRNAME), { recursive: true });
    const mine = readEnvelope(admin);
    const other: AdminKeyEnvelope = { ...mine, ciphertext: mine.ciphertext.slice(0, -2) + (mine.ciphertext.endsWith('AA') ? 'BB' : 'AA') };
    writeFileSync(adminKeyFile(target), JSON.stringify(other));
    const before = readFileSync(adminKeyFile(target), 'utf8');
    const outcome = storeAdminKeyCopy(target, envelope, readAdminPin(target));
    expect(outcome.kind).toBe('kept-different');
    expect(readFileSync(adminKeyFile(target), 'utf8')).toBe(before);
    expect(describeCopyOutcome(outcome, target).text).toMatch(/^\[warn\].*KEPT/);
  });

  it('an existing file of another public key is never replaced and never trusted', () => {
    mkdirSync(join(target, SECRETS_DIRNAME), { recursive: true });
    writeFileSync(adminKeyFile(target), JSON.stringify(encryptAdminKey(generateSigningKeyPair(), 'correct horse battery staple 7391')));
    const before = readFileSync(adminKeyFile(target), 'utf8');
    const outcome = storeAdminKeyCopy(target, envelope, readAdminPin(target));
    expect(outcome.kind).toBe('refused-existing');
    expect(readFileSync(adminKeyFile(target), 'utf8')).toBe(before);
    expect(describeCopyOutcome(outcome, target).text).toMatch(/^\[warn\].*another/s);
  });

  it('an existing file that is not readable JSON is never replaced either', () => {
    mkdirSync(join(target, SECRETS_DIRNAME), { recursive: true });
    writeFileSync(adminKeyFile(target), 'garbage');
    expect(storeAdminKeyCopy(target, envelope, readAdminPin(target)).kind).toBe('refused-existing');
    expect(readFileSync(adminKeyFile(target), 'utf8')).toBe('garbage');
  });

  it('a copy of another key than the pinned one is refused before anything is written', () => {
    const foreign = encryptAdminKey(generateSigningKeyPair(), 'correct horse battery staple 7391');
    expect(() => storeAdminKeyCopy(target, foreign, readAdminPin(target))).toThrow(/another admin key/);
    expect(existsSync(adminKeyFile(target))).toBe(false);
    expect(existsSync(join(target, SECRETS_DIRNAME))).toBe(false);
  });

  it('no copy in the approval and none here: absent, with the warning that this machine cannot administer', () => {
    const outcome = storeAdminKeyCopy(target, undefined, readAdminPin(target));
    expect(outcome).toEqual({ kind: 'absent' });
    const described = describeCopyOutcome(outcome, target);
    expect(described.state).toBe('absent');
    expect(described.text).toMatch(/^\[warn\] no encrypted admin key was received.*cannot (sign|administer)/s);
    expect(existsSync(adminKeyFile(target))).toBe(false);
  });

  it('no copy in the approval but a file here: nothing changes and nothing alarming is said', () => {
    storeAdminKeyCopy(target, envelope, readAdminPin(target));
    const outcome = storeAdminKeyCopy(target, undefined, readAdminPin(target));
    expect(outcome).toEqual({ kind: 'already-here' });
  });

  it('a folder that cannot be written is a [warn] naming the file and the fix, never a silent skip', () => {
    // A FILE where the secrets folder should be: the write cannot happen on any platform.
    writeFileSync(join(target, SECRETS_DIRNAME), 'not a folder');
    const outcome = storeAdminKeyCopy(target, envelope, readAdminPin(target));
    expect(outcome.kind).toBe('failed');
    expect(describeCopyOutcome(outcome, target).text).toMatch(/^\[warn\] the encrypted admin key could not be stored.*admin\.key\.json/s);
  });

  it('no line of the outcome contains the ciphertext, salt, iv or hint (hard rule 8)', () => {
    const lines = [
      describeCopyOutcome(storeAdminKeyCopy(target, envelope, readAdminPin(target)), target).text,
      describeCopyOutcome(storeAdminKeyCopy(target, envelope, readAdminPin(target)), target).text,
    ].join('\n');
    for (const secret of [envelope.ciphertext, envelope.kdf.salt, envelope.cipher.iv]) expect(lines).not.toContain(secret);
  });
});

describe('adminKeyCopyStatus: what `machine status` shows', () => {
  it('nothing on a machine that is not enrolled and has no file', () => {
    expect(adminKeyCopyStatus(join(root, 'nowhere'))).toBeUndefined();
  });

  it('absent on an enrolled machine without the file, saying what that means and how to get a copy', () => {
    const status = adminKeyCopyStatus(target);
    expect(status?.state).toBe('absent');
    expect(status?.text).toMatch(/^admin key copy: absent/);
    expect(status?.text).toMatch(/cannot sign/);
    expect(status?.text).toMatch(/machine admin share-key --to/);
    expect(status?.text).not.toMatch(/not built/);
  });

  it('present on the machine that holds the file, with the key id and without any content', () => {
    const status = adminKeyCopyStatus(admin);
    expect(status?.state).toBe('present');
    expect(status?.text).toContain(readAdminPin(admin).adminKeyId);
    for (const secret of [envelope.ciphertext, envelope.kdf.salt, envelope.cipher.iv, envelope.publicKey]) expect(status?.text).not.toContain(secret);
    expect(status?.text).toMatch(/passphrase is not checked/);
  });

  it('present with the KDF iterations, and the fix when they are under what a copy needs', () => {
    const status = adminKeyCopyStatus(admin);
    expect(status?.text).toContain('600000 KDF iterations');
    expect(status?.text).toMatch(/machine admin key reencrypt/);
  });

  it('a file of another key than the pinned one is a [warn]', () => {
    writeFileSync(adminKeyFile(admin), JSON.stringify(encryptAdminKey(generateSigningKeyPair(), 'correct horse battery staple 7391')));
    const status = adminKeyCopyStatus(admin);
    expect(status?.state).toBe('mismatch');
    expect(status?.text).toMatch(/^\[warn\] admin key copy:/);
  });

  it('a damaged file is a [warn] naming the file', () => {
    writeFileSync(adminKeyFile(admin), '{ nope');
    const status = adminKeyCopyStatus(admin);
    expect(status?.state).toBe('unreadable');
    expect(status?.text).toMatch(/^\[warn\] admin key copy:.*admin\.key\.json/);
  });

  it('a file without a pin is a [warn] (it cannot be checked)', () => {
    rmSync(join(admin, 'admin.json'));
    expect(adminKeyCopyStatus(admin)?.text).toMatch(/^\[warn\] admin key copy:.*no admin key is pinned/);
  });
});

describe('pendingCopyLines: a copy that waits is never silent', () => {
  const entry = (id: string) => ({ id, from: null, adminKeyId: 'k1', receivedAt: 1_800_000_000, file: envelope });

  it('no line when nothing waits', () => {
    expect(pendingCopyLines(target)).toEqual([]);
  });

  it('one [warn] per waiting copy, with its short code (no - or _) and both fixes', () => {
    addPendingCopy(target, entry('AAAAAAAAAAAAAAAAAAAAAA'), 1);
    const lines = pendingCopyLines(target);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\[warn\] an encrypted admin key copy is waiting/);
    const code = adminKeyCopyShortCode('AAAAAAAAAAAAAAAAAAAAAA');
    expect(lines[0]).toContain(`(code ${code}, `);
    expect(lines[0]).toContain(`machine admin key accept ${code} to store it, or machine admin key reject ${code}`);
    expect(lines[0]).not.toContain('AAAAAAAAAAAAAAAAAAAAAA');
    expect(lines[0]).not.toContain(envelope.ciphertext);
  });

  it('a damaged store is a [warn] naming the file, never an empty list', () => {
    mkdirSync(join(target, SECRETS_DIRNAME), { recursive: true });
    writeFileSync(pendingStoreFile(target), '{ nope');
    const lines = pendingCopyLines(target);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\[warn\].*admin-key-copy\.pending\.json/);
  });
});
