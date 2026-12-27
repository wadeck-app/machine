import {
  buildRenamedSelfRegistration as coreSelfPlan,
  documentId as coreDocumentId,
  generateSigningKeyPair,
  keyId,
  openPairSecret,
  pairSecretDocumentContext as corePairSecretDocumentContext,
  registrationReplaces,
  sealTo as coreSealTo,
  signRegistration as coreSignRegistration,
  verifyInboxDocument,
  verifyRegistration,
  type SignedRegistration,
} from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { newPair, uuid, webKeyFrom } from '../test-support/kit.js';
import { buildRenameSelf, type BuildRenameSelfInput } from './renameBuilder.js';

// Rename of THE ADMIN MACHINE from the page (decision 120): one registration for every peer, the pair secret each peer already shares with this machine sealed again
// unchanged (the daemon seals it: the page never sees a pair secret), no self-registration (this machine applies its own registration), no list of notice recipients.
// Verified and opened here by the REAL machine-core code, with the identity key of each addressee.

const NOW = 1_800_000_000;

const machine = (name: string) => ({ uuid: uuid(), name, identity: generateSigningKeyPair() });

const open = (adminPublicKey: string, to: { uuid: string; identity: { privateKeyPkcs8: Uint8Array } }, document: unknown) =>
  verifyInboxDocument(document, { adminPublicKey, selfUuid: to.uuid, now: NOW, identityPrivateKeyPkcs8: to.identity.privateKeyPkcs8 });

async function setupSelf(peerCount = 2, overrides: Partial<BuildRenameSelfInput> = {}) {
  const adminPair = newPair();
  const adminPrivateKey = await webKeyFrom(adminPair);
  const adminKeyId = keyId(adminPair.publicKey);
  const sign = (m: { uuid: string; name: string; identity: { publicKey: string } }, serial = NOW - 1000, validTo = NOW + 90 * 86_400): SignedRegistration =>
    coreSignRegistration({ v: 1, uuid: m.uuid, name: m.name, identityPublicKey: m.identity.publicKey, serial, validFrom: serial, validTo, adminKeyId }, adminPair.privateKeyPkcs8);
  const adminMachine = machine('desk');
  const others = Array.from({ length: peerCount }, (_, i) => machine(`peer-${i}`));
  const secrets = new Map(others.map((o, i) => [o.uuid, Buffer.alloc(32, i + 1)]));
  const sealedPairSecrets = Object.fromEntries(others.map((o) => [o.uuid, coreSealTo(o.identity.publicKey, secrets.get(o.uuid) as Uint8Array, corePairSecretDocumentContext(adminMachine.uuid, o.uuid, adminMachine.uuid))]));
  const input: BuildRenameSelfInput = {
    adminPrivateKey,
    adminPublicKey: adminPair.publicKey,
    adminKeyId,
    self: { uuid: adminMachine.uuid, name: adminMachine.name, identityPublicKey: adminMachine.identity.publicKey },
    heldSerial: 0,
    newName: 'main',
    machines: [adminMachine, ...others].map((m) => ({ uuid: m.uuid, name: m.name })),
    networkAliases: {},
    revokedUpTo: undefined,
    others: others.map((o) => sign(o)),
    sealedPairSecrets,
    now: NOW,
    ...overrides,
  };
  return { adminPair, adminKeyId, adminMachine, others, input, sign, secrets };
}

describe('buildRenameSelf: the registration', () => {
  it('is the registration of machine-core buildRenamedSelfRegistration, signed by the admin key, accepted by a peer that holds an older one', async () => {
    const s = await setupSelf();
    const built = await buildRenameSelf(s.input);
    expect(verifyRegistration(built.signed, { adminPublicKey: s.adminPair.publicKey, now: NOW })).toMatchObject({ ok: true });
    const core = coreSelfPlan({ self: s.input.self, adminKeyId: s.adminKeyId, heldSerial: 0, newName: 'main', machines: s.input.machines, networkAliases: {}, revokedUpTo: undefined, now: NOW });
    expect(core.ok && built.signed.body).toEqual(core.ok && core.body);
    expect(registrationReplaces({ uuid: s.adminMachine.uuid, identityPublicKey: s.adminMachine.identity.publicKey, serial: NOW - 5_000_000 }, built.signed.body)).toEqual({ ok: true, action: 'replace' });
    expect(built.newName).toBe('main');
    expect(built.noticeRecipients).toBeNull();
  });

  it('normalizes the typed name like the CLI and says so', async () => {
    const s = await setupSelf();
    const built = await buildRenameSelf({ ...s.input, newName: 'My Main' });
    expect(built.newName).toBe('my-main');
    expect(built.normalized).toBe(true);
  });
});

describe('buildRenameSelf: the documents', () => {
  it('one peer document per peer about this machine, the pair secret of the pair unchanged, ids as machine-cli distributeSelfRename; nothing for this machine, no self-registration, no list', async () => {
    const s = await setupSelf(2);
    const built = await buildRenameSelf(s.input);
    expect(built.failures).toEqual([]);
    expect(built.documents).toHaveLength(2);
    for (const other of s.others) {
      const docs = built.documents.filter((d) => d.body.to === other.uuid);
      expect(docs).toHaveLength(1);
      const opened = open(s.adminPair.publicKey, other, docs[0]);
      expect(opened, JSON.stringify(opened)).toMatchObject({ ok: true, kind: 'peer' });
      if (!opened.ok || opened.kind !== 'peer') {
        throw new Error('peer document expected');
      }
      expect(opened.registration).toEqual(built.signed.body);
      expect(openPairSecret(opened, other.identity.privateKeyPkcs8)).toBe(Buffer.from(s.secrets.get(other.uuid) as Uint8Array).toString('base64url'));
      const otherReg = s.input.others.find((r) => r.body.uuid === other.uuid) as SignedRegistration;
      expect(docs[0]?.body.id).toBe(coreDocumentId(`v2:peer:${other.uuid}:${otherReg.body.serial}:${s.adminMachine.uuid}:${built.signed.body.serial}`));
      expect(docs[0]?.body.issuedAt).toBe(built.signed.body.validFrom);
    }
    expect(built.documents.filter((d) => d.body.to === s.adminMachine.uuid)).toEqual([]);
  });

  it('a peer whose sealed pair secret is missing is a failure of that peer, the others are built', async () => {
    const s = await setupSelf(2);
    const first = s.others[0]?.uuid as string;
    const rest = Object.fromEntries(Object.entries(s.input.sealedPairSecrets).filter(([k]) => k !== first));
    const built = await buildRenameSelf({ ...s.input, sealedPairSecrets: rest });
    expect(built.failures.map((f) => [f.toUuid, f.kind])).toEqual([[first, 'peer']]);
    expect(built.failures[0]?.message).toMatch(/pair secret/);
    expect(built.documents.map((d) => d.body.to)).toEqual([s.others[1]?.uuid]);
  });

  it('with no peer there is nothing to send and the registration is still signed', async () => {
    const s = await setupSelf(0);
    const built = await buildRenameSelf(s.input);
    expect(built.documents).toEqual([]);
    expect(built.signed.body.name).toBe('main');
  });
});

describe('buildRenameSelf refuses, naming the cause and the fix, before anything is signed', () => {
  it.each([
    ['the same name', { newName: 'desk' }, /already has the name "desk"/],
    ['a name used by another machine', { newName: 'peer-1' }, /already used by machine "peer-1"/],
    ['a lookalike', { newName: 'peer1' }, /only by hyphens/],
    ['a name without a letter', { newName: '!!!' }, /letter or digit/],
    ['a revoked registration', { heldSerial: 10, revokedUpTo: 10 }, /revoked/],
  ])('%s', async (_name, over, message) => {
    const s = await setupSelf(2, over as Partial<BuildRenameSelfInput>);
    await expect(buildRenameSelf(s.input)).rejects.toThrow(message);
  });

  it('a registration of a peer that the unlocked key did not sign (altered data or another key)', async () => {
    const s = await setupSelf(1);
    const stranger = newPair();
    const forged = coreSignRegistration({ ...(s.input.others[0] as SignedRegistration).body }, stranger.privateKeyPkcs8);
    await expect(buildRenameSelf({ ...s.input, others: [forged] })).rejects.toThrow(/not signed by the admin key that was unlocked.*Nothing was signed/s);
  });

  it('a list of peers that includes this machine', async () => {
    const s = await setupSelf(1);
    const me = s.sign({ uuid: s.adminMachine.uuid, name: 'desk', identity: s.adminMachine.identity });
    await expect(buildRenameSelf({ ...s.input, others: [...s.input.others, me] })).rejects.toThrow(/include the admin machine/);
  });
});
