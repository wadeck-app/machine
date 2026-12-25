import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildDocument, documentId, generateSigningKeyPair, keyId, signMessageRights, type Json, type MessageRightsBody, type SignedDocument } from '@wadeck-app/machine-core';
import { unlockAdminKey } from './admin.js';
import { createDocumentApplier } from './documentApply.js';
import { readMachine } from './identity.js';
import { messageRightsFile, readMessageRights } from './messageRightsStore.js';
import { exportMachineInfo } from './network.js';
import { makeAdmin, ok, type TestAdmin } from './testing.js';

// A `message-rights` document applied through the ONE applier of the documents (distributed-mode.md step 6): admin signature, serial rule, atomic store, one audit line.

const ORIGIN = '6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f';

let root: string;
let adminDir: string;
let laptop: string;
let admin: TestAdmin;
let key: Awaited<ReturnType<typeof unlockAdminKey>>;
const now = () => Math.floor(Date.now() / 1000);

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-apply-mr-'));
  adminDir = join(root, 'desktop');
  laptop = join(root, 'laptop');
  for (const dir of [adminDir, laptop]) {
    mkdirSync(dir);
    await ok(dir, ['init', '--name', dir === adminDir ? 'desktop' : 'laptop']);
  }
  admin = makeAdmin(adminDir);
  await ok(laptop, ['admin', 'pin', join(adminDir, 'admin.json')]);
  key = await unlockAdminKey(adminDir, async () => admin.passphrase);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const laptopUuid = () => exportMachineInfo(laptop).uuid;
const adminPublicKey = () => admin.adminPublicKey;

function body(serial: number, over: Partial<MessageRightsBody> = {}): MessageRightsBody {
  return { v: 1, adminKeyId: admin.adminKeyId, serial, issuedAt: now(), rights: [{ receiver: laptopUuid(), origin: ORIGIN, topics: ['task'] }], ...over };
}

/** The sealed document of a payload for the laptop; `signer` signs the ENVELOPE (default: the admin key). */
function documentOf(payload: unknown, tag: string, signer: Uint8Array = key.privateKeyPkcs8): SignedDocument {
  const info = exportMachineInfo(laptop);
  return buildDocument({ kind: 'message-rights', to: info.uuid, id: documentId(`mr:${tag}`), issuedAt: now(), expiresAt: now() + 1000, payload: payload as Json, recipientIdentityPublicKey: info.identityPublicKey }, signer);
}

const audits: Array<Record<string, Json>> = [];
const applier = () => createDocumentApplier({ configDir: laptop, self: readMachine(laptop), now, audit: (e) => void audits.push(e) });
beforeEach(() => void (audits.length = 0));
const held = () => readMessageRights(laptop, adminPublicKey());

describe('message-rights document on the receiver', () => {
  it('installs the signed manifest, writes message-rights.json and audits ONE line without content', () => {
    const signed = signMessageRights(body(10), key.privateKeyPkcs8);
    const d = documentOf(signed, 'a');
    expect(applier()(d)).toMatchObject({ status: 'installed', kind: 'message-rights', id: d.body.id });
    expect(held()).toEqual(signed);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ event: 'message-rights-installed', serial: 10, entries: 1 });
    const line = JSON.stringify(audits[0]);
    expect(line).not.toContain(ORIGIN);
    expect(line).not.toContain('task');
  });

  it('the same manifest again is already-installed (same bytes), nothing audited twice', () => {
    const d = documentOf(signMessageRights(body(10), key.privateKeyPkcs8), 'a');
    const apply = applier();
    apply(d);
    expect(apply(d)).toMatchObject({ status: 'already-installed' });
    // Same manifest in another document (another id): still the same bytes.
    expect(apply(documentOf(signMessageRights(body(10), key.privateKeyPkcs8), 'b'))).toMatchObject({ status: 'already-installed' });
    expect(audits).toHaveLength(1);
  });

  it('a newer serial replaces the held one', () => {
    const apply = applier();
    apply(documentOf(signMessageRights(body(10), key.privateKeyPkcs8), 'a'));
    const wider = signMessageRights(body(11, { rights: [{ receiver: laptopUuid(), origin: ORIGIN, topics: ['other', 'task'] }] }), key.privateKeyPkcs8);
    expect(apply(documentOf(wider, 'b'))).toMatchObject({ status: 'installed' });
    expect(held()?.body.serial).toBe(11);
    expect(held()?.body.rights[0]?.topics).toEqual(['other', 'task']);
  });

  it('REPLAY: an older serial (a possibly wider manifest) is refused loudly and the held one stays', () => {
    const apply = applier();
    const older = signMessageRights(body(10, { rights: [{ receiver: laptopUuid(), origin: ORIGIN, topics: ['other', 'task'] }] }), key.privateKeyPkcs8);
    const newer = signMessageRights(body(11), key.privateKeyPkcs8);
    apply(documentOf(newer, 'new'));
    const result = apply(documentOf(older, 'old'));
    expect(result).toMatchObject({ status: 'refused', reason: 'install-refused', kind: 'message-rights' });
    expect((result as { message: string }).message).toMatch(/message-rights manifest refused \(not-newer\).*serial 10.*serial 11/);
    expect(held()).toEqual(newer);
  });

  it('an equal serial with other content is refused too (never a silent swap)', () => {
    const apply = applier();
    apply(documentOf(signMessageRights(body(10), key.privateKeyPkcs8), 'a'));
    const other = signMessageRights(body(10, { rights: [{ receiver: laptopUuid(), origin: ORIGIN, topics: ['other', 'task'] }] }), key.privateKeyPkcs8);
    expect(apply(documentOf(other, 'b'))).toMatchObject({ status: 'refused', reason: 'install-refused' });
    expect(held()?.body.rights[0]?.topics).toEqual(['task']);
  });

  it('FORGED: a manifest signed by another key is refused, nothing is written', () => {
    const stranger = generateSigningKeyPair();
    const forged = signMessageRights(body(10, { adminKeyId: keyId(stranger.publicKey) }), stranger.privateKeyPkcs8);
    const result = applier()(documentOf(forged, 'f'));
    expect(result).toMatchObject({ status: 'refused', reason: 'invalid-payload' });
    expect((result as { message: string }).message).toMatch(/wrong-admin-key/);
    expect(existsSync(messageRightsFile(laptop))).toBe(false);
    expect(audits).toHaveLength(0);
  });

  it('FORGED: the admin key id copied but the signature made by another key is refused (bad-signature)', () => {
    const stranger = generateSigningKeyPair();
    const forged = signMessageRights(body(10), stranger.privateKeyPkcs8);
    expect(applier()(documentOf(forged, 'g'))).toMatchObject({ status: 'refused', reason: 'invalid-payload' });
    expect(existsSync(messageRightsFile(laptop))).toBe(false);
  });

  it('NON-ADMIN cannot widen: a document whose envelope is not signed by the admin is unverified, the held manifest stays', () => {
    const apply = applier();
    const held1 = signMessageRights(body(10), key.privateKeyPkcs8);
    apply(documentOf(held1, 'a'));
    const peer = generateSigningKeyPair();
    const wide = signMessageRights(body(99, { rights: [{ receiver: laptopUuid(), origin: ORIGIN, topics: ['a', 'b', 'task'] }] }), peer.privateKeyPkcs8);
    expect(apply(documentOf(wide, 'w', peer.privateKeyPkcs8))).toMatchObject({ status: 'unverified', reason: 'bad-signature' });
    expect(held()).toEqual(held1);
  });

  it('a widened body with the old signature is refused (the signature covers the rights)', () => {
    const signed = signMessageRights(body(10), key.privateKeyPkcs8);
    const tampered = { body: { ...signed.body, rights: [{ receiver: laptopUuid(), origin: ORIGIN, topics: ['task', 'zzz'] }] }, signature: signed.signature };
    expect(applier()(documentOf(tampered, 't'))).toMatchObject({ status: 'refused', reason: 'invalid-payload' });
    expect(existsSync(messageRightsFile(laptop))).toBe(false);
  });

  it('a stored file that was damaged is trouble of this machine (error naming the file), not a verdict on the document', () => {
    const apply = applier();
    apply(documentOf(signMessageRights(body(10), key.privateKeyPkcs8), 'a'));
    // Damage the file, then a newer manifest arrives.
    const file = messageRightsFile(laptop);
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    raw.signed.body.k = 7;
    writeFileSync(file, JSON.stringify(raw));
    const result = apply(documentOf(signMessageRights(body(11), key.privateKeyPkcs8), 'b'));
    expect(result).toMatchObject({ status: 'error', kind: 'message-rights' });
    expect((result as { message: string }).message).toContain(file);
  });
});
