import {
  generateSigningKeyPair,
  keyId,
  signNoticeRecipients as coreSignNoticeRecipients,
  signRegistration as coreSignRegistration,
  verifyInboxDocument,
  verifyNoticeRecipients,
  compareNoticeRecipients,
  documentId as coreDocumentId,
  type RegistrationBody,
  type SignedRegistration,
} from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { newPair, uuid, webKeyFrom } from '../test-support/kit.js';
import { buildNoticeRecipients, type BuildNoticeRecipientsInput } from './noticeRecipientsBuilder.js';

// The list of notice recipients from the page: the signed list and the sealed documents that carry it, built in the browser with the unlocked key. Opened and
// verified here by the REAL machine-core code, against the ids machine-cli `putNoticeRecipients` derives.

const NOW = 1_800_000_000;

const machine = (name: string) => ({ uuid: uuid(), name, identity: generateSigningKeyPair() });

async function setup(peerCount = 2, overrides: Partial<BuildNoticeRecipientsInput> = {}) {
  const adminPair = newPair();
  const adminPrivateKey = await webKeyFrom(adminPair);
  const adminKeyId = keyId(adminPair.publicKey);
  const sign = (m: { uuid: string; name: string; identity: { publicKey: string } }): SignedRegistration => {
    const body: RegistrationBody = { v: 1, uuid: m.uuid, name: m.name, identityPublicKey: m.identity.publicKey, serial: NOW - 1000, validFrom: NOW - 1000, validTo: NOW + 90 * 86_400, adminKeyId };
    return coreSignRegistration(body, adminPair.privateKeyPkcs8);
  };
  const adminMachine = machine('desk');
  const peers = Array.from({ length: peerCount }, (_, i) => machine(`peer-${i}`));
  const input: BuildNoticeRecipientsInput = {
    adminPrivateKey,
    adminPublicKey: adminPair.publicKey,
    adminUuid: adminMachine.uuid,
    current: null,
    recipients: [adminMachine.uuid, peers[0]?.uuid as string],
    machines: [adminMachine, ...peers].map((m) => ({ uuid: m.uuid, name: m.name })),
    registrations: peers.map(sign),
    now: NOW,
    ...overrides,
  };
  return { adminPair, adminKeyId, adminMachine, peers, input, sign };
}

const open = (adminPublicKey: string, to: { uuid: string; identity: { privateKeyPkcs8: Uint8Array } }, document: unknown) =>
  verifyInboxDocument(document, { adminPublicKey, selfUuid: to.uuid, now: NOW, identityPrivateKeyPkcs8: to.identity.privateKeyPkcs8 });

describe('buildNoticeRecipients: the signed list', () => {
  it('a first list: serial = now, recipients sorted, verified by machine-core against the admin key', async () => {
    const s = await setup();
    const built = await buildNoticeRecipients(s.input);
    expect(verifyNoticeRecipients(built.signed, { adminPublicKey: s.adminPair.publicKey })).toMatchObject({ ok: true });
    expect(built.signed.body).toEqual({ v: 1, adminKeyId: s.adminKeyId, serial: NOW, issuedAt: NOW, recipients: [...s.input.recipients].sort() });
  });

  it('is dated above the stored serial when that one is later than now, and replaces it (compareNoticeRecipients)', async () => {
    const s = await setup();
    const stored = coreSignNoticeRecipients({ v: 1, adminKeyId: s.adminKeyId, serial: NOW + 50, issuedAt: NOW, recipients: [s.adminMachine.uuid] }, s.adminPair.privateKeyPkcs8);
    const built = await buildNoticeRecipients({ ...s.input, current: stored });
    expect(built.signed.body.serial).toBe(NOW + 51);
    expect(compareNoticeRecipients(stored, built.signed)).toBe('newer');
  });

  it('refuses a stored list the unlocked key did not sign, with the fix, before signing anything', async () => {
    const s = await setup();
    const other = newPair();
    const stored = coreSignNoticeRecipients({ v: 1, adminKeyId: keyId(other.publicKey), serial: NOW, issuedAt: NOW, recipients: [s.adminMachine.uuid] }, other.privateKeyPkcs8);
    await expect(buildNoticeRecipients({ ...s.input, current: stored })).rejects.toThrow(/not signed by the admin key that was unlocked.*Nothing was signed/s);
  });

  it('refuses a recipient that is neither this machine nor a trusted peer', async () => {
    const s = await setup();
    await expect(buildNoticeRecipients({ ...s.input, recipients: [uuid()] })).rejects.toThrow(/not a machine this one trusts.*Nothing was signed/s);
  });

  it('refuses more than 8 recipients and a duplicate-free empty list is allowed (information only)', async () => {
    const s = await setup(9, {});
    await expect(buildNoticeRecipients({ ...s.input, recipients: [s.adminMachine.uuid, ...s.peers.map((p) => p.uuid)] })).rejects.toThrow(/too many recipients/);
    const empty = await buildNoticeRecipients({ ...s.input, recipients: [] });
    expect(empty.signed.body.recipients).toEqual([]);
  });
});

describe('buildNoticeRecipients: the documents', () => {
  it('one sealed notice-recipients document per trusted peer (not the admin machine), with the id machine-cli derives, opened by the peer', async () => {
    const s = await setup();
    const built = await buildNoticeRecipients(s.input);
    expect(built.failures).toEqual([]);
    expect(built.documents).toHaveLength(2);
    for (const peer of s.peers) {
      const document = built.documents.find((d) => d.body.to === peer.uuid);
      expect(document?.body.id).toBe(coreDocumentId(`v2:notice-recipients:${peer.uuid}:${built.signed.body.serial}:${built.signed.signature}`));
      expect(document?.body.expiresAt).toBeGreaterThan(NOW);
      const opened = open(s.adminPair.publicKey, peer, document);
      expect(opened).toMatchObject({ ok: true, kind: 'notice-recipients' });
    }
    expect(built.documents.some((d) => d.body.to === s.adminMachine.uuid)).toBe(false);
  });

  it('refuses a registration the unlocked key did not sign, and the admin machine among the peers to inform', async () => {
    const s = await setup();
    const forged = coreSignRegistration({ ...(s.input.registrations[0] as SignedRegistration).body }, newPair().privateKeyPkcs8);
    await expect(buildNoticeRecipients({ ...s.input, registrations: [forged] })).rejects.toThrow(/not signed by the admin key that was unlocked/);
    const adminAmong = { ...(s.input.registrations[0] as SignedRegistration), body: { ...(s.input.registrations[0] as SignedRegistration).body, uuid: s.adminMachine.uuid } };
    await expect(buildNoticeRecipients({ ...s.input, registrations: [adminAmong] })).rejects.toThrow(/admin machine/);
  });
});
