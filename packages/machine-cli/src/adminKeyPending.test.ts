import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildAdminKeyCopyDocument, DOCUMENT_DOMAIN_V2, documentId, encryptAdminKey, generateSigningKeyPair, signDocument, type AdminKeyEnvelope, type Json, type SignedDocument } from '@wadeck-app/machine-core';
import { adminKeyFile, unlockAdminKey } from './admin.js';
import { addPendingCopy, MAX_PENDING_COPIES, pendingStoreFile, readPendingStore } from './adminKeyPending.js';
import { createDocumentApplier } from './documentApply.js';
import { readMachine } from './identity.js';
import { exportMachineInfo } from './network.js';
import { SECRETS_DIRNAME } from './paths.js';
import { makeAdmin, ok, type TestAdmin } from './testing.js';

// WP4 of admin-key-distribution.md: an `admin-key-copy` document that verifies is kept PENDING on the receiving machine. It is NEVER applied by itself: no
// key file is written until a human runs `machine admin key accept`.

let root: string;
let adminDir: string;
let laptop: string;
let admin: TestAdmin;
const now = () => Math.floor(Date.now() / 1000);
const SENDER = '33333333-3333-4333-8333-333333333333';

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-keypending-'));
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

async function copyDocument(over: { file?: AdminKeyEnvelope; to?: string; issuedAt?: number; expiresAt?: number } = {}): Promise<SignedDocument> {
  const key = await unlockAdminKey(adminDir, async () => admin.passphrase);
  const info = exportMachineInfo(laptop);
  return buildAdminKeyCopyDocument(
    { to: over.to ?? info.uuid, from: SENDER, file: over.file ?? adminFile(), issuedAt: over.issuedAt ?? now() - 5, expiresAt: over.expiresAt ?? now() + 1000, recipientIdentityPublicKey: info.identityPublicKey },
    key.privateKeyPkcs8,
  );
}

const events: Array<Record<string, Json>> = [];
const applier = (hooks: { onInstalled?: () => void } = {}) => {
  events.length = 0;
  return createDocumentApplier({ configDir: laptop, self: readMachine(laptop), now, audit: (e) => void events.push(e), ...hooks });
};

describe('an admin-key-copy document is kept pending, never applied', () => {
  it('stores it as pending and writes NO key file', async () => {
    const document = await copyDocument();
    expect(applier()(document)).toMatchObject({ status: 'installed', kind: 'admin-key-copy', id: document.body.id });
    expect(existsSync(adminKeyFile(laptop))).toBe(false);
    const { pending } = readPendingStore(laptop);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ id: document.body.id, from: SENDER, adminKeyId: admin.adminKeyId });
    expect(pending[0]?.file).toEqual(adminFile());
  });

  it('the pending store is a 0600 file in the 0700 secrets folder', async () => {
    applier()(await copyDocument());
    expect(pendingStoreFile(laptop)).toBe(join(laptop, SECRETS_DIRNAME, 'admin-key-copy.pending.json'));
    if (process.platform !== 'win32') {
      expect(statSync(pendingStoreFile(laptop)).mode & 0o777).toBe(0o600);
      expect(statSync(join(laptop, SECRETS_DIRNAME)).mode & 0o777).toBe(0o700);
    }
  });

  it('the same document again is idempotent: already-installed, one pending entry, one audit line', async () => {
    const apply = applier();
    const document = await copyDocument();
    expect(apply(document)).toMatchObject({ status: 'installed' });
    expect(apply(document)).toMatchObject({ status: 'already-installed', kind: 'admin-key-copy' });
    expect(readPendingStore(laptop).pending).toHaveLength(1);
    expect(events.filter((e) => e.event === 'admin-key-copy-received')).toHaveLength(1);
  });

  it('audits the arrival with the id, the sender and the key id, and never the file, the hint or a passphrase', async () => {
    const hinted = encryptAdminKey({ publicKey: admin.adminPublicKey, privateKeyPkcs8: (await unlockAdminKey(adminDir, async () => admin.passphrase)).privateKeyPkcs8 }, 'correct horse battery staple 7391', { hint: 'a private reminder' });
    const document = await copyDocument({ file: hinted });
    applier()(document);
    expect(events).toEqual([expect.objectContaining({ event: 'admin-key-copy-received', id: document.body.id, from: SENDER, adminKeyId: admin.adminKeyId })]);
    const text = JSON.stringify(events);
    expect(text).not.toContain(hinted.ciphertext);
    expect(text).not.toContain('a private reminder');
    expect(text).not.toContain(hinted.kdf.salt);
  });

  it('does not call onInstalled: nothing a daemon caches changed', async () => {
    let installed = 0;
    applier({ onInstalled: () => void installed++ })(await copyDocument());
    expect(installed).toBe(0);
  });

  it('refuses a document whose file is another key (nothing pending, nothing audited as received)', async () => {
    const foreign = encryptAdminKey(generateSigningKeyPair(), 'correct horse battery staple 7391');
    const result = applier()(await copyDocument({ file: foreign }));
    expect(result).toMatchObject({ status: 'refused', kind: 'admin-key-copy' });
    expect(readPendingStore(laptop).pending).toHaveLength(0);
    expect(events).toEqual([]);
  });

  it('refuses a forged signature as unverified', async () => {
    const stranger = generateSigningKeyPair();
    const info = exportMachineInfo(laptop);
    const forged = buildAdminKeyCopyDocument({ to: info.uuid, from: SENDER, file: adminFile(), issuedAt: now() - 5, expiresAt: now() + 1000, recipientIdentityPublicKey: info.identityPublicKey }, stranger.privateKeyPkcs8);
    expect(applier()(forged)).toMatchObject({ status: 'unverified' });
    expect(readPendingStore(laptop).pending).toHaveLength(0);
  });

  it('a document for another machine is refused (wrong-recipient)', async () => {
    const result = applier()(await copyDocument({ to: '22222222-2222-4222-8222-222222222222' }));
    expect(result).toMatchObject({ status: 'refused', reason: 'wrong-recipient' });
    expect(readPendingStore(laptop).pending).toHaveLength(0);
  });

  it('an expired document is refused', async () => {
    expect(applier()(await copyDocument({ issuedAt: now() - 5000, expiresAt: now() - 2000 }))).toMatchObject({ status: 'refused', reason: 'expired' });
  });

  it('a copy for a machine that already holds the SAME file is already-installed: nothing pending', async () => {
    mkdirSync(join(laptop, SECRETS_DIRNAME), { recursive: true });
    writeFileSync(adminKeyFile(laptop), `${JSON.stringify(adminFile(), null, 2)}\n`);
    expect(applier()(await copyDocument())).toMatchObject({ status: 'already-installed' });
    expect(readPendingStore(laptop).pending).toHaveLength(0);
    expect(events).toEqual([]);
  });

  it('a copy for a machine that holds ANOTHER file of the same key is refused with the fix, and its file is untouched', async () => {
    mkdirSync(join(laptop, SECRETS_DIRNAME), { recursive: true });
    const key = await unlockAdminKey(adminDir, async () => admin.passphrase);
    const other = encryptAdminKey({ publicKey: admin.adminPublicKey, privateKeyPkcs8: key.privateKeyPkcs8 }, 'another passphrase of this machine 12');
    writeFileSync(adminKeyFile(laptop), `${JSON.stringify(other, null, 2)}\n`);
    const result = applier()(await copyDocument());
    expect(result).toMatchObject({ status: 'refused', kind: 'admin-key-copy' });
    expect((result as { message: string }).message).toMatch(/already holds an encrypted admin key file.*kept.*move it away/is);
    expect(JSON.parse(readFileSync(adminKeyFile(laptop), 'utf8'))).toEqual(other);
    expect(readPendingStore(laptop).pending).toHaveLength(0);
  });

  it('a machine that has not pinned the admin key says not-enrolled', async () => {
    const document = await copyDocument();
    const fresh = join(root, 'fresh');
    mkdirSync(fresh);
    await ok(fresh, ['init', '--name', 'fresh']);
    expect(createDocumentApplier({ configDir: fresh, self: readMachine(fresh), now })(document)).toMatchObject({ status: 'not-enrolled' });
  });

  it('a kind this build does not know is refused as unknown-kind with the update fix (what a build older than this one answers to a copy)', async () => {
    const key = await unlockAdminKey(adminDir, async () => admin.passphrase);
    const info = exportMachineInfo(laptop);
    const body = { v: 2, kind: 'future-kind', to: info.uuid, id: documentId('future'), issuedAt: now() - 5, expiresAt: now() + 1000, payload: { sealed: 'AAAA' } };
    const document = { body, signature: signDocument(DOCUMENT_DOMAIN_V2, body as unknown as Json, key.privateKeyPkcs8) };
    const result = applier()(document);
    expect(result).toMatchObject({ status: 'refused', reason: 'unknown-kind' });
    expect((result as { message: string }).message).toMatch(/machine cli update/);
    expect(readPendingStore(laptop).pending).toHaveLength(0);
  });
});

describe('the pending store', () => {
  const file = (): AdminKeyEnvelope => adminFile();

  it('refuses the (MAX + 1)th pending copy loudly, with the fix', () => {
    for (let i = 0; i < MAX_PENDING_COPIES; i++) addPendingCopy(laptop, { id: `id${String(i).padStart(20, '0')}`, from: SENDER, adminKeyId: admin.adminKeyId, receivedAt: now(), file: file() }, now());
    expect(() => addPendingCopy(laptop, { id: 'idoverflow0000000000000', from: SENDER, adminKeyId: admin.adminKeyId, receivedAt: now(), file: file() }, now())).toThrow(/admin key copy refused \(pending-full\).*machine admin key reject/s);
  });

  it('a corrupt store is reported with the file name and the fix, never read as empty', () => {
    mkdirSync(join(laptop, SECRETS_DIRNAME), { recursive: true });
    writeFileSync(pendingStoreFile(laptop), '{ nope');
    expect(() => readPendingStore(laptop)).toThrow(/admin-key-copy\.pending\.json.*not valid JSON/s);
  });

  it('an absent store is an empty one', () => {
    expect(readPendingStore(laptop)).toEqual({ pending: [] });
  });
});
