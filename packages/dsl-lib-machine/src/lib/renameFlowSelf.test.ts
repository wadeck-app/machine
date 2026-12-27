import {
  encryptAdminKey,
  generateSigningKeyPair,
  keyId,
  NO_EXPIRY_SECONDS,
  openPairSecret,
  pairSecretDocumentContext,
  sealTo,
  signRegistration as coreSignRegistration,
  verifyInboxDocument,
  verifyRegistration,
  type RegistrationBody,
  type SignedDocument,
  type SignedRegistration,
} from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { adminKeyHolder } from './adminKeyHolder.js';
import type { AllowApi } from './allowFlow.js';
import { loadRenameContext, previewRename, signAndRename, type RenameContext } from './renameFlow.js';
import { recordAuditReport } from './auditReports.testUtil.js';
import { assertNoPassphraseSent, extensionFor, resetExtensionRouteAfterEach } from './signer/extensionRoute.testUtil.js';

// Rename of THE ADMIN MACHINE from the page (decision 120): no registration of it is held, the daemon seals the pair secret of each pair, the page signs ONE registration and one
// peer document per peer. Real crypto; the server side is a recording stub.

const PASSPHRASE = 'correct horse battery staple 7391';
const NOW = Math.floor(Date.now() / 1000);
const admin = generateSigningKeyPair();
const keyFile = JSON.stringify(encryptAdminKey(admin, PASSPHRASE));
const uuid = (n: number): string => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const ME = { uuid: uuid(1), name: 'desktop', identity: generateSigningKeyPair() };
const LAPTOP = { uuid: uuid(2), name: 'laptop', identity: generateSigningKeyPair() };
const SERVER = { uuid: uuid(3), name: 'server', identity: generateSigningKeyPair() };
const SECRET = Buffer.alloc(32, 9);

const registrationOf = (m: { uuid: string; name: string; identity: { publicKey: string } }): SignedRegistration => {
  const body: RegistrationBody = { v: 1, uuid: m.uuid, name: m.name, identityPublicKey: m.identity.publicKey, serial: NOW - 100, validFrom: NOW - 100, validTo: NOW + 90 * 86_400, adminKeyId: keyId(admin.publicKey) };
  return coreSignRegistration(body, admin.privateKeyPkcs8);
};
const sealedFor = (m: typeof LAPTOP): string => sealTo(m.identity.publicKey, SECRET, pairSecretDocumentContext(ME.uuid, m.uuid, ME.uuid));

const context = (over: Partial<RenameContext> = {}): RenameContext => ({
  ok: true,
  adminMachine: { uuid: ME.uuid, name: ME.name },
  adminPublicKey: admin.publicKey,
  adminKeyId: keyId(admin.publicKey),
  machine: { uuid: ME.uuid, name: ME.name, serial: 0, keyId: keyId(ME.identity.publicKey) },
  current: null,
  self: { identityPublicKey: ME.identity.publicKey, heldSerial: 0, sealedPairSecrets: { [LAPTOP.uuid]: sealedFor(LAPTOP), [SERVER.uuid]: sealedFor(SERVER) } },
  machines: [{ uuid: ME.uuid, name: ME.name }, { uuid: LAPTOP.uuid, name: LAPTOP.name }, { uuid: SERVER.uuid, name: SERVER.name }],
  networkAliases: {},
  revokedUpTo: null,
  others: [registrationOf(LAPTOP), registrationOf(SERVER)],
  noticeRecipients: null,
  ...over,
});

const answer = {
  ok: true,
  subject: { uuid: ME.uuid, name: 'main' },
  failed: false,
  report: {},
  text: { out: '[ok] 2 document(s) stored by the relay for 2 machine(s)\n', err: '' },
  machines: [{ uuid: LAPTOP.uuid, name: 'laptop', state: 'inbox', code: 'inbox', reason: 'waiting in the relay inbox', next: 'installs by itself at its next check, nothing to do' }],
  retry: 'machine admin rename main main',
};

type Sent = Array<{ method: string; path: string; body?: unknown }>;
function stubApi(ctx: unknown = context()): AllowApi & { sent: Sent } {
  const sent: Sent = [];
  return {
    sent,
    async elevate() {},
    async get(path: string) {
      sent.push({ method: 'GET', path });
      if (path === '/admin-key') {
        return { ok: true, file: keyFile };
      }
      if (path.startsWith('/rename-context/')) {
        return ctx;
      }
      throw new Error(`no stub for GET ${path}`);
    },
    async post(path: string, body: unknown) {
      // The audit report of a failed action (decision 125) is not a document: kept apart (auditReports.testUtil.ts).
      if (recordAuditReport(path, body)) {
        return { ok: true };
      }
      sent.push({ method: 'POST', path, body });
      return answer;
    },
  } as unknown as AllowApi & { sent: Sent };
}

describe('the context of the admin machine', () => {
  it('is accepted: no current registration, a self block', async () => {
    const loaded = await loadRenameContext(stubApi(), { uuid: ME.uuid, name: ME.name });
    expect(loaded.current).toBeNull();
    expect(loaded.self?.heldSerial).toBe(0);
  });
  it('a context with neither a registration nor a self block is refused as an older backend', async () => {
    await expect(loadRenameContext(stubApi({ ...context(), self: undefined }), { uuid: ME.uuid, name: ME.name })).rejects.toThrow(/unexpected answer/);
  });
});

describe('previewRename of the admin machine', () => {
  it('a valid name shows the serial the new registration takes (the clock)', () => {
    expect(previewRename(context(), 'Main', NOW)).toMatchObject({ ok: true, name: 'main', normalized: true, serial: NOW });
  });
  it('the same name, a name taken and a lookalike are refused with the words of the CLI', () => {
    expect(previewRename(context(), 'desktop', NOW)).toMatchObject({ ok: false, message: expect.stringMatching(/already has the name/) });
    expect(previewRename(context(), 'laptop', NOW)).toMatchObject({ ok: false, message: expect.stringMatching(/already used by machine "laptop"/) });
    expect(previewRename(context(), 'lap-top', NOW)).toMatchObject({ ok: false, message: expect.stringMatching(/only by hyphens/) });
  });
});

describe('signAndRename of the admin machine', () => {
  it('posts { uuid, signed, documents, noticeRecipients: null }: one registration, one peer document per peer carrying the unchanged pair secret, nothing for this machine', async () => {
    const api = stubApi();
    const result = await signAndRename(api, context(), 'main', PASSPHRASE, NOW);
    expect(api.sent.map((s) => `${s.method} ${s.path}`)).toEqual(['GET /admin-key', 'POST /rename']);
    const posted = api.sent[1]?.body as { uuid: string; signed: SignedRegistration; documents: SignedDocument[]; noticeRecipients: unknown };
    expect(Object.keys(posted).sort()).toEqual(['documents', 'noticeRecipients', 'signed', 'uuid']);
    expect(posted.noticeRecipients).toBeNull();
    expect(posted.uuid).toBe(ME.uuid);
    expect(verifyRegistration(posted.signed, { adminPublicKey: admin.publicKey, now: NOW })).toMatchObject({ ok: true });
    expect(posted.signed.body).toMatchObject({ uuid: ME.uuid, name: 'main', serial: NOW, identityPublicKey: ME.identity.publicKey, validTo: NOW + NO_EXPIRY_SECONDS });
    expect(posted.documents.map((d) => `${d.body.to}:${d.body.kind}`).sort()).toEqual([`${LAPTOP.uuid}:peer`, `${SERVER.uuid}:peer`].sort());
    for (const m of [LAPTOP, SERVER]) {
      const d = posted.documents.find((x) => x.body.to === m.uuid);
      const opened = verifyInboxDocument(d, { adminPublicKey: admin.publicKey, selfUuid: m.uuid, now: NOW, identityPrivateKeyPkcs8: m.identity.privateKeyPkcs8 });
      if (!opened.ok || opened.kind !== 'peer') {
        throw new Error('peer document expected');
      }
      expect(openPairSecret(opened, m.identity.privateKeyPkcs8)).toBe(SECRET.toString('base64url'));
    }
    expect(JSON.stringify(api.sent.slice(1))).not.toContain(PASSPHRASE);
    expect(result).toMatchObject({ oldName: 'desktop', newName: 'main' });
    expect(adminKeyHolder.current()).toBeNull();
  });

  it('a name the plan refuses is never signed, not even the key file read', async () => {
    const api = stubApi();
    await expect(signAndRename(api, context(), 'laptop', PASSPHRASE, NOW)).rejects.toThrow(/already used by machine "laptop".*Nothing was signed/s);
    expect(api.sent).toEqual([]);
  });
});


describe('with the signer extension (signOnlyWithExtension ON)', () => {
  resetExtensionRouteAfterEach();

  it('the rename of the admin machine signs the registration and each peer document through the extension: one popup each, no key file read', async () => {
    const fake = await extensionFor(admin);
    const api = stubApi();
    const result = await signAndRename(api, context(), 'main', null, NOW);
    expect(result).toMatchObject({ oldName: 'desktop', newName: 'main' });
    expect(fake.shown[0]?.domain).toBe('machine/registration/v1');
    expect(fake.shown.length).toBeGreaterThan(1);
    expect(api.sent.some((s) => s.path === '/admin-key')).toBe(false);
    expect(api.sent.some((s) => s.path === '/rename')).toBe(true);
    assertNoPassphraseSent(fake);
  });
});
