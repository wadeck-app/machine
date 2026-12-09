import { generateSigningKeyPair, keyId, signRegistration as coreSignRegistration, type RegistrationBody, type SignedRegistration } from '@wadeck-app/machine-core';
import { beforeAll, describe, expect, it } from 'vitest';
import { newPair, uuid, webKeyFrom } from '../../test-support/kit.js';
import { buildApproval } from '../approvalBuilder.js';
import { buildDistribution } from '../distributionBuilder.js';
import { approveWith, distributeWith, NO_OPERATIONS_MESSAGE, type SignerOperations } from '../operationSigner.js';
import { buildRename } from '../renameBuilder.js';
import { signBody, type BodySigner } from '../signed.js';
import { OperationReplyError, readApprovalReply, readDistributionReply } from './operationReplies.js';

const NOW = 1_800_000_000;

let w: Awaited<ReturnType<typeof world>>;
async function world() {
  const adminPair = newPair();
  const privateKey = await webKeyFrom(adminPair);
  const adminKeyId = keyId(adminPair.publicKey);
  const machine = (name: string) => ({ uuid: uuid(), name, identity: generateSigningKeyPair() });
  const sign = (m: { uuid: string; name: string; identity: { publicKey: string } }, serial = NOW - 1000): SignedRegistration => {
    const body: RegistrationBody = { v: 1, uuid: m.uuid, name: m.name, identityPublicKey: m.identity.publicKey, serial, validFrom: serial, validTo: serial + 90 * 86_400, adminKeyId };
    return coreSignRegistration(body, adminPair.privateKeyPkcs8);
  };
  return { adminPair, privateKey, adminKeyId, machine, sign, admin: machine('desk'), subject: machine('laptop'), others: [machine('peer-0'), machine('peer-1')] };
}
beforeAll(async () => {
  w = await world();
});

const ident = (m: { uuid: string; name: string; identity: { publicKey: string } }) => ({ uuid: m.uuid, name: m.name, identityPublicKey: m.identity.publicKey });

async function approvalFixture() {
  const candidate = { ...ident(w.subject), random: 'B'.repeat(21) + 'A' };
  const request = { candidate, adminMachine: ident(w.admin), adminKeyId: w.adminKeyId, adminPublicKey: w.adminPair.publicKey, now: NOW };
  const built = await buildApproval({ ...request, adminPrivateKey: w.privateKey });
  const reply = JSON.parse(JSON.stringify({ v: 1, ok: true, operation: 'approve-candidacy', now: NOW, ...built })) as Record<string, any>;
  return { request, reply };
}

async function distributionFixture(over: { aliases?: boolean; selfRegistration?: boolean } = {}) {
  const request = { adminPublicKey: w.adminPair.publicKey, adminUuid: w.admin.uuid, subject: w.sign(w.subject, NOW), others: w.others.map((o) => w.sign(o)), noticeRecipients: null, aliases: null, now: NOW, selfRegistration: over.selfRegistration === true };
  const built = await buildDistribution({ ...request, adminPrivateKey: w.privateKey });
  const reply = JSON.parse(JSON.stringify({ v: 1, ok: true, operation: 'distribute', now: NOW, ...built })) as Record<string, any>;
  return { request, reply };
}

describe('readApprovalReply', () => {
  it('accepts what buildApproval produced', async () => {
    const { request, reply } = await approvalFixture();
    const built = await readApprovalReply(reply, request);
    expect(built.finalCode).toBe(reply.finalCode);
    expect(built.registrations.candidate.body.uuid).toBe(w.subject.uuid);
    expect(built.adminImport?.adminUuid).toBe(w.admin.uuid);
  });

  it('accepts an approval with no pair (the candidate is the admin machine)', async () => {
    const candidate = { ...ident(w.subject), random: 'B'.repeat(21) + 'A' };
    const request = { candidate, adminMachine: ident(w.subject), adminKeyId: w.adminKeyId, adminPublicKey: w.adminPair.publicKey, now: NOW };
    const built = await buildApproval({ ...request, adminPrivateKey: w.privateKey });
    const reply = JSON.parse(JSON.stringify({ v: 1, ok: true, operation: 'approve-candidacy', now: NOW, ...built }));
    expect((await readApprovalReply(reply, request)).adminImport).toBeNull();
  });

  const tampers: Array<[string, (r: Record<string, any>) => void, RegExp]> = [
    ['another operation', (r) => (r.operation = 'distribute'), /something other than an approval/],
    ['not ok', (r) => (r.ok = false), /something other than an approval/],
    ['no time', (r) => delete r.now, /no time/],
    ['no security code', (r) => delete r.finalCode, /security code/],
    ['a registration of another name', (r) => (r.registrations.candidate.body.name = 'evil'), /does not verify/],
    ['a registration signature altered', (r) => (r.registrations.candidate.signature = 'A'.repeat(86)), /does not verify/],
    ['a serial that is not the reply time', (r) => (r.now = NOW + 5), /serial, start and validity/],
    ['an approval for another candidacy', (r) => (r.approval.random = 'C'.repeat(21) + 'A'), /another candidacy/],
    ['an approval without a sealed part', (r) => (r.approval.sealed = ''), /malformed/],
    ['an import for another admin machine', (r) => (r.adminImport.adminUuid = uuid()), /import for the admin machine/],
    ['an import with another registration', (r) => (r.adminImport.registration = r.registrations.adminMachine), /another registration/],
    ['no import although there is a pair', (r) => (r.adminImport = null), /import for the admin machine/],
    ['no admin machine registration although there is a pair', (r) => delete r.registrations.adminMachine, /no signed registration for the admin machine/],
  ];
  it.each(tampers)('refuses %s', async (_n, tamper, message) => {
    const { request, reply } = await approvalFixture();
    tamper(reply);
    await expect(readApprovalReply(reply, request)).rejects.toThrow(OperationReplyError);
    await expect(readApprovalReply(reply, request)).rejects.toThrow(message);
  });

  it('refuses a registration signed by another admin key', async () => {
    const { request, reply } = await approvalFixture();
    const other = newPair();
    const body = { ...reply.registrations.candidate.body, adminKeyId: keyId(other.publicKey) };
    reply.registrations.candidate = coreSignRegistration(body, other.privateKeyPkcs8);
    await expect(readApprovalReply(reply, request)).rejects.toThrow(/does not verify with the admin key pinned/);
  });

  it('every refusal says nothing is posted and what to update', async () => {
    const { request, reply } = await approvalFixture();
    reply.registrations.candidate.body.name = 'evil';
    await expect(readApprovalReply(reply, request)).rejects.toThrow(/Nothing is posted.*Update the Machine signer extension/s);
  });
});

describe('readDistributionReply', () => {
  it('accepts what buildDistribution produced, with a self-registration when asked', async () => {
    const { request, reply } = await distributionFixture({ selfRegistration: true });
    const built = await readDistributionReply(reply, request);
    expect(built.documents.length).toBe(reply.documents.length);
    expect(built.noticeRecipients).not.toBeNull();
  });

  const tampers: Array<[string, (r: Record<string, any>) => void, RegExp]> = [
    ['another operation', (r) => (r.operation = 'approve-candidacy'), /something other than a distribution/],
    ['no documents', (r) => delete r.documents, /no list of documents/],
    ['a document altered after signing', (r) => (r.documents[0].body.expiresAt += 1), /does not verify/],
    ['a document to a machine of nobody', (r) => (r.documents[0].body.to = uuid()), /does not verify|not part of the request/],
    ['a repeated document', (r) => r.documents.push(structuredClone(r.documents[0])), /repeats one/],
    ['aliases that were not asked for', async (r) => (r.documents[0].body.kind = 'aliases'), /does not verify|aliases that were not asked for/],
    ['a malformed failure', (r) => r.failures.push({ toUuid: 1 }), /failure of the distribution is malformed/],
    ['a list of notice recipients that does not verify', (r) => (r.noticeRecipients.signature = 'A'.repeat(86)), /new list of notice recipients does not verify/],
  ];
  it.each(tampers)('refuses %s', async (_n, tamper, message) => {
    const { request, reply } = await distributionFixture();
    tamper(reply);
    await expect(readDistributionReply(reply, request)).rejects.toThrow(OperationReplyError);
    await expect(readDistributionReply(reply, request)).rejects.toThrow(message);
  });

  it('refuses a self-registration document that was not asked for, even when it is correctly signed', async () => {
    const withOwn = await distributionFixture({ selfRegistration: true });
    await expect(readDistributionReply(withOwn.reply, { ...withOwn.request, selfRegistration: false })).rejects.toThrow(/was not to receive its own/);
  });

  it('refuses a new list when one is stored', async () => {
    const { request, reply } = await distributionFixture();
    await expect(readDistributionReply(reply, { ...request, noticeRecipients: { body: { v: 1, adminKeyId: w.adminKeyId, serial: 1, issuedAt: NOW, recipients: [w.admin.uuid] }, signature: 'A'.repeat(86) } })).rejects.toThrow(/although one is stored/);
  });
});

describe('approveWith and distributeWith', () => {
  const request = () => ({ candidate: { ...ident(w.subject), random: 'B'.repeat(21) + 'A' }, adminMachine: ident(w.admin), adminKeyId: w.adminKeyId, adminPublicKey: w.adminPair.publicKey, now: NOW });

  it('with a key: builds here', async () => {
    const built = await approveWith(w.privateKey, request());
    expect(built.registrations.candidate.body.uuid).toBe(w.subject.uuid);
  });

  it('with a signer that has operations: delegates and never builds here', async () => {
    const calls: string[] = [];
    const operations: SignerOperations = {
      approveCandidacy: async () => {
        calls.push('approve');
        return { approval: { v: 2, random: 'x', sealed: 'y' }, adminImport: null, finalCode: '1', registrations: {} as never };
      },
      distribute: async () => {
        calls.push('distribute');
        return { documents: [], noticeRecipients: null, failures: [] };
      },
    };
    const signer: BodySigner = { kind: 'body-signer', operations, signBody: (d, b) => signBody(d, b, w.privateKey) };
    await approveWith(signer, request());
    await distributeWith(signer, { adminPublicKey: w.adminPair.publicKey, adminUuid: w.admin.uuid, subject: w.sign(w.subject), others: [], noticeRecipients: null, aliases: null, now: NOW });
    expect(calls).toEqual(['approve', 'distribute']);
  });

  it('with a signer that has none: loud, naming the fix', async () => {
    const signer: BodySigner = { kind: 'body-signer', signBody: (d, b) => signBody(d, b, w.privateKey) };
    await expect(approveWith(signer, request())).rejects.toThrow(NO_OPERATIONS_MESSAGE);
    await expect(distributeWith(signer, { adminPublicKey: w.adminPair.publicKey, adminUuid: w.admin.uuid, subject: w.sign(w.subject), others: [], noticeRecipients: null, aliases: null, now: NOW })).rejects.toThrow(/update the Machine signer extension/);
  });

  it('buildRename with a signer: the registration is signed through the signer, the distribution (with the self-registration) through its operations', async () => {
    const seen: Array<{ selfRegistration: boolean | undefined; subjectName: string }> = [];
    const signer: BodySigner = {
      kind: 'body-signer',
      signBody: (d, b) => signBody(d, b, w.privateKey),
      operations: {
        approveCandidacy: async () => {
          throw new Error('not used');
        },
        distribute: async (r) => {
          seen.push({ selfRegistration: r.selfRegistration, subjectName: r.subject.body.name });
          return { documents: [], noticeRecipients: null, failures: [] };
        },
      },
    };
    const current = w.sign(w.subject);
    const built = await buildRename({
      adminPrivateKey: signer,
      adminPublicKey: w.adminPair.publicKey,
      adminUuid: w.admin.uuid,
      current,
      newName: 'laptop-two',
      machines: [{ uuid: w.admin.uuid, name: 'desk' }, { uuid: w.subject.uuid, name: 'laptop' }],
      networkAliases: {},
      revokedUpTo: undefined,
      others: [],
      noticeRecipients: null,
      now: NOW,
    });
    expect(built.signed.body.name).toBe('laptop-two');
    expect(seen).toEqual([{ selfRegistration: true, subjectName: 'laptop-two' }]);
  });
});
