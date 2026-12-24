import { generateSigningKeyPair, keyId, signRegistration as coreSignRegistration, type RegistrationBody } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { createExtensionBodySigner, SignerError } from './bodySigner.js';
import { createFakeExtensionPort } from './fakePort.js';
import type { ExtensionPort } from './port.js';

// The page side of the E4 operations: what it sends (inputs only), how it reads refusals, and that it checks what comes back.

const NOW = Math.floor(Date.now() / 1000);
const uuid = (n: number): string => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const admin = generateSigningKeyPair();
const adminKeyId = keyId(admin.publicKey);
const machine = (n: number, name: string) => ({ uuid: uuid(n), name, identityPublicKey: generateSigningKeyPair().publicKey });
const candidate = { ...machine(2, 'laptop'), random: 'B'.repeat(21) + 'A' };
const adminMachine = machine(1, 'desktop');
const request = { candidate, adminMachine, adminKeyId, adminPublicKey: admin.publicKey, now: NOW };
const registration = (m: { uuid: string; name: string; identityPublicKey: string }) => {
  const body: RegistrationBody = { v: 1, uuid: m.uuid, name: m.name, identityPublicKey: m.identityPublicKey, serial: NOW, validFrom: NOW, validTo: NOW + 86_400, adminKeyId };
  return coreSignRegistration(body, admin.privateKeyPkcs8);
};
const identity = { adminKeyId, adminPublicKey: admin.publicKey };

const portAnswering = (answer: unknown): ExtensionPort & { sent: unknown[] } => {
  const sent: unknown[] = [];
  return { sent, send: async (m) => (sent.push(m), answer), detect: async () => ({ state: 'present', code: 'ok', reason: 'stub' }) };
};

describe('the operations of the extension signer, page side', () => {
  it('sends the inputs of the operation and nothing else: no time, no validity, no passphrase, no derived value', async () => {
    const port = portAnswering({ ok: false, code: 'declined', message: 'refused' });
    const signer = createExtensionBodySigner(port, { ...identity, label: 'Approve laptop' });
    await expect(signer.operations!.approveCandidacy(request)).rejects.toThrow(SignerError);
    expect(port.sent[0]).toEqual({ v: 1, type: 'approve-candidacy', adminKeyId, candidate, adminMachine, label: 'Approve laptop' });
    await expect(signer.operations!.distribute({ adminPublicKey: admin.publicKey, adminUuid: adminMachine.uuid, subject: registration(candidate), others: [], noticeRecipients: null, aliases: null, now: NOW, selfRegistration: true })).rejects.toThrow(SignerError);
    expect(Object.keys(port.sent[1] as object).sort()).toEqual(['adminKeyId', 'adminUuid', 'aliases', 'label', 'noticeRecipients', 'others', 'selfRegistration', 'subject', 'type', 'v']);
  });

  it('an extension that does not know the message (an older build) says to update it, never a vague refusal', async () => {
    const signer = createExtensionBodySigner(portAnswering({ ok: false, code: 'unknown-type', field: 'type', message: 'type "approve-candidacy" is not known' }), identity);
    await expect(signer.operations!.approveCandidacy(request)).rejects.toThrow(/out of date.*Update the extension.*Nothing was signed/s);
  });

  it('refuses to ask for a limited validity: the extension decides, and the message names the command line', async () => {
    const port = portAnswering({});
    const signer = createExtensionBodySigner(port, identity);
    await expect(signer.operations!.approveCandidacy({ ...request, validForDays: 30 })).rejects.toThrow(/no expiry.*command line/s);
    expect(port.sent).toEqual([]);
  });

  it('refuses a request that names another admin key than the one pinned, before asking', async () => {
    const port = portAnswering({});
    const signer = createExtensionBodySigner(port, identity);
    const other = generateSigningKeyPair();
    await expect(signer.operations!.approveCandidacy({ ...request, adminKeyId: keyId(other.publicKey), adminPublicKey: other.publicKey })).rejects.toThrow(/another admin key/);
    expect(port.sent).toEqual([]);
  });

  it('an answer that does not fit the request is a bad-reply naming that nothing is posted', async () => {
    const fake = await createFakeExtensionPort();
    // The fake signs with its own key, which is not the pinned one: whatever it builds does not verify.
    const signer = createExtensionBodySigner(fake, { adminKeyId: fake.keyId, adminPublicKey: admin.publicKey });
    const err = await signer.operations!.approveCandidacy({ ...request, adminKeyId: fake.keyId, adminPublicKey: admin.publicKey }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SignerError);
    expect((err as SignerError).code).toBe('bad-reply');
  });

  it('a malformed answer is bad-reply with the sentence "Nothing is posted"', async () => {
    const signer = createExtensionBodySigner(portAnswering({ ok: true, operation: 'distribute' }), identity);
    const err = await signer.operations!.approveCandidacy(request).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SignerError);
    expect((err as SignerError).code).toBe('bad-reply');
    expect((err as SignerError).message).toMatch(/Nothing is posted/);
  });
});
