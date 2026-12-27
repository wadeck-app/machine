import {
  encryptAdminKey,
  generateSigningKeyPair,
  keyId,
  NOTICE_RECIPIENTS_SUBJECT_UUID as CORE_SUBJECT_UUID,
  signNoticeRecipients,
  signRegistration as coreSignRegistration,
  verifyInboxDocument,
  verifyNoticeRecipients,
  type RegistrationBody,
  type SignedDocument,
  type SignedNoticeRecipients,
  type SignedRegistration,
} from '@wadeck-app/machine-core';
import { unlockAdminKey } from '@wadeck-app/machine-webcrypto';
import { afterEach, describe, expect, it } from 'vitest';
import { adminKeyHolder } from './adminKeyHolder.js';
import type { AllowApi } from './allowFlow.js';
import { recordAuditReport } from './auditReports.testUtil.js';
import { loadNoticeRecipientsContext, NOTICE_RECIPIENTS_SUBJECT_UUID, previewNoticeChange, signAndSetNoticeRecipients, type NoticeRecipientsContext } from './noticeRecipientsFlow.js';
import { assertNoPassphraseSent, extensionFor, resetExtensionRouteAfterEach } from './signer/extensionRoute.testUtil.js';

// The list of notice recipients from the page without React: context (after the PIN), a live preview of the change, then ONE unlock that signs the new list and the
// documents for the trusted peers, the key locked (or kept by the holder) before anything is posted. Real crypto, recording stub server.

const PASSPHRASE = 'correct horse battery staple 7391';
const NOW = Math.floor(Date.now() / 1000);
const admin = generateSigningKeyPair();
const keyFile = JSON.stringify(encryptAdminKey(admin, PASSPHRASE));

const uuid = (n: number): string => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const ADMIN_MACHINE = { uuid: uuid(1), name: 'desktop' };
const LAPTOP = { uuid: uuid(2), name: 'laptop', identity: generateSigningKeyPair() };
const PEER = { uuid: uuid(3), name: 'server', identity: generateSigningKeyPair() };

const registrationOf = (m: { uuid: string; name: string; identity: { publicKey: string } }): SignedRegistration => {
  const body: RegistrationBody = { v: 1, uuid: m.uuid, name: m.name, identityPublicKey: m.identity.publicKey, serial: NOW - 100, validFrom: NOW - 100, validTo: NOW + 90 * 86_400, adminKeyId: keyId(admin.publicKey) };
  return coreSignRegistration(body, admin.privateKeyPkcs8);
};
const listOf = (recipients: string[], serial = NOW - 50): SignedNoticeRecipients =>
  signNoticeRecipients({ v: 1, adminKeyId: keyId(admin.publicKey), serial, issuedAt: serial, recipients: [...recipients].sort() }, admin.privateKeyPkcs8);

const context = (over: Partial<NoticeRecipientsContext> = {}): NoticeRecipientsContext => ({
  ok: true,
  adminMachine: ADMIN_MACHINE,
  adminPublicKey: admin.publicKey,
  adminKeyId: keyId(admin.publicKey),
  current: listOf([ADMIN_MACHINE.uuid]),
  machines: [ADMIN_MACHINE, { uuid: LAPTOP.uuid, name: LAPTOP.name }, { uuid: PEER.uuid, name: PEER.name }],
  recipients: [registrationOf(LAPTOP), registrationOf(PEER)],
  max: 8,
  ...over,
});

const RETRY = 'machine admin notify-to desktop laptop';
const DELIVERED = [
  { uuid: LAPTOP.uuid, name: 'laptop', state: 'delivered', code: 'direct', reason: 'took the documents directly', next: 'nothing to do' },
  { uuid: PEER.uuid, name: 'server', state: 'inbox', code: 'inbox', reason: 'waiting in the relay inbox', next: 'installs by itself at its next check, nothing to do' },
];
const FAILED = [{ uuid: PEER.uuid, name: 'server', state: 'failed', code: 'not-stored', reason: 'documents not stored', next: `run \`${RETRY}\`` }];
const answerOf = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  ok: true,
  serial: NOW,
  recipients: [ADMIN_MACHINE, { uuid: LAPTOP.uuid, name: 'laptop' }],
  changed: true,
  failed: false,
  report: {},
  text: { out: '[ok] 2 document(s) stored by the relay for 2 machine(s)\n', err: '' },
  machines: DELIVERED,
  retry: RETRY,
  ...over,
});

interface Sent { method: string; path: string; body?: unknown }
function stubApi(answers: { post?: unknown | Error; get?: Record<string, unknown | Error> } = {}): AllowApi & { sent: Sent[]; elevated: number } {
  const sent: Sent[] = [];
  const api = {
    sent,
    elevated: 0,
    async elevate() { api.elevated++; },
    async get(path: string) {
      sent.push({ method: 'GET', path });
      const answer = answers.get?.[path] ?? (path === '/admin-key' ? { ok: true, file: keyFile } : undefined);
      if (answer instanceof Error) {
        throw answer;
      }
      if (answer === undefined) {
        throw new Error(`no stub for GET ${path}`);
      }
      return answer;
    },
    async post(path: string, body: unknown) {
      if (recordAuditReport(path, body)) {
        return { ok: true };
      }
      sent.push({ method: 'POST', path, body });
      const answer = answers.post ?? answerOf();
      if (answer instanceof Error) {
        throw answer;
      }
      return answer;
    },
  };
  return api;
}

const BOTH = [ADMIN_MACHINE.uuid, LAPTOP.uuid];

afterEach(() => adminKeyHolder.lock());

describe('loadNoticeRecipientsContext', () => {
  it('asks for the PIN first, then reads the context', async () => {
    const api = stubApi({ get: { '/notice-recipients-context': context() } });
    const loaded = await loadNoticeRecipientsContext(api);
    expect(api.elevated).toBe(1);
    expect(api.sent).toEqual([{ method: 'GET', path: '/notice-recipients-context' }]);
    expect(loaded.machines).toHaveLength(3);
  });
  it('refuses an answer that is not a context, with the fix', async () => {
    const api = stubApi({ get: { '/notice-recipients-context': { ok: true } } });
    await expect(loadNoticeRecipientsContext(api)).rejects.toThrow(/unexpected answer.*update the machine module/s);
  });
  it('a refusal of the module is the error, as it is worded', async () => {
    const api = stubApi({ get: { '/notice-recipients-context': new Error('this machine has no admin key: run this page on the admin machine') } });
    await expect(loadNoticeRecipientsContext(api)).rejects.toThrow(/no admin key/);
  });
});

describe('previewNoticeChange: what the panel says before the passphrase', () => {
  it('names who is added and who is removed, and what stays', () => {
    const p = previewNoticeChange(context(), [LAPTOP.uuid, PEER.uuid]);
    expect(p).toMatchObject({ changed: true, added: [{ uuid: LAPTOP.uuid, name: 'laptop' }, { uuid: PEER.uuid, name: 'server' }], removed: [{ uuid: ADMIN_MACHINE.uuid, name: 'desktop' }], kept: [] });
    expect(p.problem).toBeUndefined();
  });
  it('the same selection as the stored list is no change', () => {
    expect(previewNoticeChange(context(), [ADMIN_MACHINE.uuid])).toMatchObject({ changed: false, kept: [{ uuid: ADMIN_MACHINE.uuid }] });
  });
  it('no list stored yet: everything ticked is added', () => {
    expect(previewNoticeChange(context({ current: null }), BOTH)).toMatchObject({ changed: true, removed: [], added: [{ name: 'desktop' }, { name: 'laptop' }] });
  });
  it('refuses more than the maximum, with the number', () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ uuid: uuid(i + 1), name: `m${i}` }));
    expect(previewNoticeChange(context({ machines: many }), many.map((m) => m.uuid)).problem).toMatch(/at most 8.*9/);
  });
  it('refuses a machine the context does not know, naming the fix', () => {
    expect(previewNoticeChange(context(), [uuid(9)]).problem).toMatch(/not a machine this one trusts.*reload the page/i);
  });
});

describe('signAndSetNoticeRecipients: one unlock, the key locked before the network', () => {
  it('posts exactly { signed, documents }; the list verifies; one document per trusted peer; no secret in the bytes', async () => {
    const api = stubApi();
    const events: string[] = [];
    const result = await signAndSetNoticeRecipients(api, context(), BOTH, PASSPHRASE, NOW, { onSigned: () => events.push('signed') });
    expect(api.sent.map((s) => `${s.method} ${s.path}`)).toEqual(['GET /admin-key', 'POST /notice-recipients']);
    expect(events).toEqual(['signed']);
    const posted = api.sent[1]?.body as { signed: SignedNoticeRecipients; documents: SignedDocument[] };
    expect(Object.keys(posted).sort()).toEqual(['documents', 'signed']);
    expect(verifyNoticeRecipients(posted.signed, { adminPublicKey: admin.publicKey })).toMatchObject({ ok: true });
    expect(posted.signed.body.recipients).toEqual([...BOTH].sort());
    expect(posted.signed.body.serial).toBeGreaterThan(NOW - 50);
    expect(posted.documents.map((d) => d.body.to).sort()).toEqual([LAPTOP.uuid, PEER.uuid].sort());
    for (const d of posted.documents) {
      const target = d.body.to === LAPTOP.uuid ? LAPTOP : PEER;
      expect(d.body.kind).toBe('notice-recipients');
      expect(verifyInboxDocument(d, { adminPublicKey: admin.publicKey, selfUuid: target.uuid, now: NOW, identityPrivateKeyPkcs8: target.identity.privateKeyPkcs8 }).ok).toBe(true);
    }
    const wire = JSON.stringify(api.sent.slice(1));
    expect(wire).not.toContain(PASSPHRASE);
    expect(wire).not.toContain(Buffer.from(admin.privateKeyPkcs8).toString('base64url'));
    expect(result.recipients.map((r) => r.name)).toEqual(['desktop', 'laptop']);
  });

  it('with the key held by the page: no passphrase, no read of the key file, the held key signs', async () => {
    adminKeyHolder.hold(await unlockAdminKey(keyFile, PASSPHRASE, { extractable: false }), { ms: 60_000 });
    const api = stubApi();
    await signAndSetNoticeRecipients(api, context(), BOTH, null, NOW);
    expect(api.sent.map((s) => `${s.method} ${s.path}`)).toEqual(['POST /notice-recipients']);
    const posted = api.sent[0]?.body as { signed: SignedNoticeRecipients };
    expect(verifyNoticeRecipients(posted.signed, { adminPublicKey: admin.publicKey })).toMatchObject({ ok: true });
  });

  it('no passphrase and a locked key: refused with the fix, nothing posted', async () => {
    const api = stubApi();
    await expect(signAndSetNoticeRecipients(api, context(), BOTH, null, NOW)).rejects.toThrow(/admin key is locked.*Nothing was signed/);
    expect(api.sent).toEqual([]);
  });

  it('a wrong passphrase: loud, nothing posted but the read of the key file', async () => {
    const api = stubApi();
    await expect(signAndSetNoticeRecipients(api, context(), BOTH, 'not the passphrase', NOW)).rejects.toThrow();
    expect(api.sent.map((s) => s.method)).toEqual(['GET']);
  });

  it('a key that is not the pinned one: refused, nothing posted', async () => {
    const api = stubApi();
    const other = generateSigningKeyPair();
    await expect(signAndSetNoticeRecipients(api, context({ adminKeyId: keyId(other.publicKey), adminPublicKey: other.publicKey }), BOTH, PASSPHRASE, NOW)).rejects.toThrow(/not the admin key pinned on this machine/);
    expect(api.sent.map((s) => s.method)).toEqual(['GET']);
  });

  it('a selection the preview refuses is never signed: nothing is read or posted', async () => {
    const api = stubApi();
    await expect(signAndSetNoticeRecipients(api, context(), [uuid(9)], PASSPHRASE, NOW)).rejects.toThrow(/not a machine this one trusts.*Nothing was signed/);
    expect(api.sent).toEqual([]);
  });

  it('a selection equal to the stored list is not signed either, and says so', async () => {
    const api = stubApi();
    await expect(signAndSetNoticeRecipients(api, context(), [ADMIN_MACHINE.uuid], PASSPHRASE, NOW)).rejects.toThrow(/already the list.*nothing to sign/i);
    expect(api.sent).toEqual([]);
  });

  it('the module or the daemon refuses: its message is the error', async () => {
    const api = stubApi({ post: new Error('the list the page signed does not replace the installed one: reload the page and try again. Nothing was installed') });
    await expect(signAndSetNoticeRecipients(api, context(), BOTH, PASSPHRASE, NOW)).rejects.toThrow(/reload the page and try again/);
  });

  it('delivered or waiting in the inbox: the headline says what was done; no retry', async () => {
    const result = await signAndSetNoticeRecipients(stubApi(), context(), BOTH, PASSPHRASE, NOW);
    expect(result.distribution).toMatchObject({ status: 'delivered', said: 'Request notices now go to desktop, laptop.', waiting: 1 });
    expect(result.retryDelivery).toBeUndefined();
  });

  it('a partial delivery keeps the retry command; the retry goes through the reserved subject uuid, with no passphrase', async () => {
    const sent: Array<{ path: string; body: unknown }> = [];
    const base = stubApi({ post: answerOf({ failed: true, text: { out: '', err: '[error] server (x): notice-recipients document not stored: relay down\n' }, machines: FAILED }) });
    const api = { ...base, post: async (path: string, body: unknown) => (path === '/delivery-retry' ? (sent.push({ path, body }), answerOf({ machines: DELIVERED })) : base.post(path, body)) };
    const result = await signAndSetNoticeRecipients(api, context(), BOTH, PASSPHRASE, NOW);
    expect(result.distribution).toMatchObject({ status: 'partial', retryCommand: RETRY });
    const again = await (result.retryDelivery as () => Promise<{ status: string }>)();
    expect(sent).toEqual([{ path: '/delivery-retry', body: { uuid: NOTICE_RECIPIENTS_SUBJECT_UUID } }]);
    expect(again.status).toBe('delivered');
  });

  it('an answer without the list of machines is loud: the list may be installed, the page says how to check and what to run', async () => {
    const answer = { ok: true, serial: NOW, recipients: [], changed: true, failed: false, report: {}, text: { out: '[ok] x\n', err: '' }, retry: RETRY };
    await expect(signAndSetNoticeRecipients(stubApi({ post: answer }), context(), BOTH, PASSPHRASE, NOW)).rejects.toThrow(/unexpected answer.*update the machine module.*machine admin notify-to/s);
  });
});

describe('NOTICE_RECIPIENTS_SUBJECT_UUID', () => {
  it('is the reserved uuid of machine-core (the page cannot import machine-core values: it is copied, and kept equal here)', () => {
    expect(NOTICE_RECIPIENTS_SUBJECT_UUID).toBe(CORE_SUBJECT_UUID);
  });
});


describe('with the signer extension (signOnlyWithExtension ON)', () => {
  resetExtensionRouteAfterEach();

  it('signs the list and each document through the extension: one popup each, no key file read, no passphrase', async () => {
    const fake = await extensionFor(admin);
    const api = stubApi();
    await signAndSetNoticeRecipients(api, context(), BOTH, null, NOW);
    expect(fake.shown[0]?.domain).toBe('machine/notice-recipients/v1');
    expect(fake.shown.slice(1).every((s) => s.domain === 'machine/document/v2')).toBe(true);
    expect(api.sent.some((s) => s.path === '/admin-key')).toBe(false);
    expect(api.sent.some((s) => s.path === '/notice-recipients')).toBe(true);
    assertNoPassphraseSent(fake);
  });
});
