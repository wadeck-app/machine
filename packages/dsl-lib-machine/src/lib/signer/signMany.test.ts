import { generateSigningKeyPair, keyId, signNoticeRecipients as coreSignList, signPolicy as coreSignPolicy,verifyInboxDocument, type SignedNoticeRecipients } from '@wadeck-app/machine-core';
import { isRecord } from '@wadeck-app/machine-core/src/isRecord.js';
import { DOCUMENT_DOMAIN_V2, MESSAGE_TYPES, POLICY_DOMAIN, POLICY_READ_DOMAIN, verifyBody } from '@wadeck-app/machine-webcrypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { signAndSubmitAllow, signAndSubmitBatch, type AllowApi, type AllowContext } from '../allowFlow.js';
import { recordAuditReport, takeAuditReports } from '../auditReports.testUtil.js';
import { createExtensionBodySigner } from './bodySigner.js';
import { createFakeExtensionPort, type FakeExtension } from './fakePort.js';
import type { ExtensionPort } from './port.js';
import { signerRoute } from './signerRoute.js';

// ONE confirmation for ONE user action (protocol 2 `sign-many`): the fake extension counts the windows it showed (`shown`), the page counts the messages it sent (`received`).

const SELF = '22222222-2222-4222-8222-222222222222';
const PEERS = ['11111111-1111-4111-8111-111111111111', '33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444'];
const NOW = Math.floor(Date.now() / 1000);
let fake: FakeExtension;
let posted: Array<{ path: string; body: Record<string, unknown> }>;
const identities = new Map<string, ReturnType<typeof generateSigningKeyPair>>();

function api(): AllowApi {
  return {
    async elevate() {},
    async get(path: string) {
      throw new Error(`unexpected GET ${path}`);
    },
    async post(path: string, body: unknown) {
      // `/wake`: asked before a policy read (MACH-260, covered by policyReadFlow.test.ts), not a document.
      if (recordAuditReport(path, body) || path === '/wake') {
        return { ok: true };
      }
      // MACH-174: the page reads the policy of another machine first (the read is signed by the extension too).
      if (path === '/policy-read') {
        const machine = (body as { machine: string }).machine;
        return { ok: true, read: true, target: { uuid: machine, name: 'laptop' }, version: 0, highestSeen: 0, current: null, notes: [], cache: { change: 'none' } };
      }
      posted.push({ path, body: body as Record<string, unknown> });
      return { ok: true, target: { uuid: PEERS[0], name: 'laptop' }, version: 1, delivery: 'inbox' };
    },
  };
}
function inbox(uuid: string, noticeRecipients?: AllowContext['noticeRecipients']): AllowContext {
  const identity = identities.get(uuid) ?? generateSigningKeyPair();
  identities.set(uuid, identity);
  return {
    ok: true,
    target: { uuid, name: `box-${uuid.slice(0, 2)}`, identityPublicKey: identity.publicKey },
    toSelf: false,
    policyMode: 'admin',
    adminKeyId: fake.keyId,
    adminPublicKey: fake.publicKey,
    current: null,
    source: 'the last one signed here',
    delivery: 'inbox',
    ...(noticeRecipients === undefined ? {} : { noticeRecipients }),
  } as AllowContext;
}
const sentManies = () => fake.received.filter((m) => (m as { type?: string }).type === 'sign-many');
const sentSigns = () => fake.received.filter((m) => (m as { type?: string }).type === 'sign');

beforeEach(async () => {
  posted = [];
  fake = await createFakeExtensionPort();
  signerRoute.reset();
  signerRoute.setPort(fake);
  signerRoute.setEnabled(true);
});
afterEach(() => signerRoute.reset());

describe('Allow with the extension: ONE confirmation for the policy, its sealed copy, the notice list and its sealed copy', () => {
  it('a new notice list: 4 documents, one window, one message, the same post as before', async () => {
    const ctx = inbox(PEERS[0] as string, { selfUuid: SELF, current: null });
    await signAndSubmitAllow(api(), ctx, { shell: 'sh', command: 'uptime' }, null, NOW);
    // MACH-174: one extra confirmation for the read (a policy-read is one `sign`), then ONE window for every document.
    expect(fake.shown).toHaveLength(2);
    expect(sentManies()).toHaveLength(1);
    expect(sentSigns()).toHaveLength(1);
    const body = posted[0]?.body as { policy: { body: never; signature: string }; document: unknown; noticeRecipients: { signed: SignedNoticeRecipients; document: unknown } };
    expect(Object.keys(body).sort()).toEqual(['document', 'noticeRecipients', 'policy']);
    expect(await verifyBody(POLICY_DOMAIN, body.policy as never, fake.publicKey)).toBe(true);
    expect(await verifyBody(DOCUMENT_DOMAIN_V2, body.document as never, fake.publicKey)).toBe(true);
    expect(body.noticeRecipients.signed.body).toMatchObject({ recipients: [SELF], adminKeyId: fake.keyId });
    const identity = identities.get(PEERS[0] as string) as ReturnType<typeof generateSigningKeyPair>;
    const opened = verifyInboxDocument(body.document, { adminPublicKey: fake.publicKey, selfUuid: PEERS[0] as string, now: NOW, identityPrivateKeyPkcs8: identity.privateKeyPkcs8 });
    expect(opened.ok).toBe(true);
    if (opened.ok && opened.kind === 'policy') {
      expect(opened.policy).toEqual(body.policy);
    }
    expect(verifyInboxDocument(body.noticeRecipients.document, { adminPublicKey: fake.publicKey, selfUuid: PEERS[0] as string, now: NOW, identityPrivateKeyPkcs8: identity.privateKeyPkcs8 })).toMatchObject({ ok: true, kind: 'notice-recipients' });
  });

  it('a stored notice list: one confirmation, the stored list is sealed as it is and no new list is signed', async () => {
    const adminKey = await storedKey();
    const stored = coreSignList({ v: 1, adminKeyId: fake.keyId, serial: NOW - 500, issuedAt: NOW - 500, recipients: [SELF] }, adminKey);
    await signAndSubmitAllow(api(), inbox(PEERS[0] as string, { selfUuid: SELF, current: stored }), { shell: 'sh', command: 'uptime' }, null, NOW);
    expect(fake.shown).toHaveLength(2);
    const message = sentManies()[0] as { items: Array<{ kind: string; domain?: string }> };
    expect(message.items.filter((i) => i.kind === 'sign').map((i) => i.domain)).toEqual([POLICY_DOMAIN]);
    expect((posted[0]?.body as { noticeRecipients: { signed: unknown } }).noticeRecipients.signed).toEqual(stored);
  });

  it('no notice list in the context (an older module backend): the policy of the target cannot be read, so NOTHING is signed, the extension is not asked, and the fix is said', async () => {
    await expect(signAndSubmitAllow(api(), inbox(PEERS[0] as string), { shell: 'sh', command: 'uptime' }, null, NOW)).rejects.toThrow(/older than this page.*app-core-cli update/s);
    expect(fake.shown).toHaveLength(0);
    expect(posted).toEqual([]);
  });

  it('a batch over 3 machines: ONE confirmation for every document of every machine', async () => {
    const groups = PEERS.map((uuid) => ({ context: inbox(uuid, { selfUuid: SELF, current: null }), entries: [{ shell: 'sh', command: 'uptime' }, { shell: 'sh', command: 'df' }] }));
    const outcomes = await signAndSubmitBatch(api(), groups, { kind: 'once' } as never, null, NOW);
    expect(outcomes.map((o) => o.status)).toEqual(['posted', 'posted', 'posted']);
    // The reads of the 3 machines are ONE sign-many (one extra confirmation), the documents another.
    expect(fake.shown).toHaveLength(2);
    expect(sentManies()).toHaveLength(2);
    const readItems = (sentManies()[0] as { items: Array<{ domain?: string }> }).items;
    expect(readItems.map((i) => i.domain)).toEqual([POLICY_READ_DOMAIN, POLICY_READ_DOMAIN, POLICY_READ_DOMAIN]);
    expect((sentManies()[1] as { items: unknown[] }).items).toHaveLength(12);
    expect(posted).toHaveLength(3);
    for (const p of posted) expect(Object.keys(p.body).sort()).toEqual(['document', 'noticeRecipients', 'policy']);
  });

  it('the human refuses the one window: nothing is posted and the reason is said', async () => {
    fake.behavior.popup = 'refuse';
    fake.behavior.refuseReason = 'I did not ask for this';
    await expect(signAndSubmitAllow(api(), inbox(PEERS[0] as string, { selfUuid: SELF, current: null }), { shell: 'sh', command: 'uptime' }, null, NOW)).rejects.toMatchObject({ code: 'declined', message: expect.stringMatching(/Nothing was signed.*I did not ask for this/) });
    expect(posted).toEqual([]);
  });

  it('MACH-338: a plain Refuse (here at the read) is one line and nothing is reported as a failure', async () => {
    fake.behavior.popup = 'refuse';
    takeAuditReports();
    await expect(signAndSubmitAllow(api(), inbox(PEERS[0] as string, { selfUuid: SELF, current: null }), { shell: 'sh', command: 'uptime' }, null, NOW)).rejects.toMatchObject({ code: 'declined', message: 'Refused. Nothing was signed.' });
    expect(takeAuditReports()).toEqual([]);
  });

  it('no passphrase and no key material in any message sent', async () => {
    await signAndSubmitAllow(api(), inbox(PEERS[0] as string, { selfUuid: SELF, current: null }), { shell: 'sh', command: 'uptime' }, null, NOW);
    for (const m of fake.received) expect(JSON.stringify(m)).not.toMatch(/passphrase|privateKey/i);
  });

  it('MACH-338: the list signed before goes with the new one, so that the extension shows only the change', async () => {
    const { current, ctx } = await signedSelf();
    await signAndSubmitAllow(api(), ctx, { shell: 'sh', command: 'df' }, null, NOW);
    expect((sentManies()[0] as { items: Array<{ previous?: unknown }> }).items[0]?.previous).toEqual(current);
  });

  it('MACH-338: an extension older than the field gets no `previous` (it would refuse the whole message)', async () => {
    const { ctx } = await signedSelf();
    fake.behavior.previousPolicy = false;
    await signAndSubmitAllow(api(), ctx, { shell: 'sh', command: 'df' }, null, NOW);
    expect((sentManies()[0] as { items: Array<{ previous?: unknown }> }).items[0]).not.toHaveProperty('previous');
  });

  it('the setting OFF is untouched: the extension is not asked', async () => {
    signerRoute.setEnabled(false);
    await expect(signAndSubmitAllow(api(), inbox(PEERS[0] as string), { shell: 'sh', command: 'uptime' }, null, NOW)).rejects.toThrow();
    expect(fake.received).toEqual([]);
  });
});

/** This machine's own policy, version 1 with one command, signed by the admin key the fake extension holds. */
async function signedSelf() {
  const pkcs8 = await storedKey();
  const current = coreSignPolicy({ v: 1, target: SELF, version: 1, baseVersion: 0, adminKeyId: fake.keyId, issuedAt: NOW - 100, notBefore: NOW - 100, notAfter: NOW + 86_400, defaults: [{ shell: 'sh', command: 'uptime' }], peers: {} }, pkcs8);
  const ctx = { ...inbox(SELF), toSelf: true, delivery: 'install', current } as AllowContext;
  return { current, ctx };
}

async function storedKey(): Promise<Uint8Array> {
  // The fake holds a CryptoKey only: a stored list is signed by a throwaway admin and the fake is rebuilt around that admin key.
  const admin = generateSigningKeyPair();
  const privateKey = await crypto.subtle.importKey('pkcs8', admin.privateKeyPkcs8 as BufferSource, 'Ed25519', false, ['sign']);
  fake = await createFakeExtensionPort({ key: { privateKey, publicKey: admin.publicKey } });
  signerRoute.setPort(fake);
  expect(fake.keyId).toBe(keyId(admin.publicKey));
  return admin.privateKeyPkcs8;
}

describe('createExtensionBodySigner.signMany: every answer is checked before anything is posted', () => {
  const items = (w: FakeExtension) => [
    { kind: 'sign' as const, domain: POLICY_DOMAIN as 'machine/policy/v1', body: policyBody(w) as never },
    { kind: 'seal' as const, docKind: 'policy' as const, of: 0, to: PEERS[0] as string, recipientIdentityPublicKey: generateSigningKeyPair().publicKey },
  ];
  const policyBody = (w: FakeExtension) => ({ v: 1, target: PEERS[0] as string, version: 1, baseVersion: 0, adminKeyId: w.keyId, issuedAt: NOW, notBefore: NOW, notAfter: NOW + 86_400, defaults: [{ shell: 'sh', command: 'uptime' }], peers: {} });
  const replyRecord = async (reply: Promise<unknown>): Promise<Record<string, unknown>> => {
    const value = await reply;
    if (!isRecord(value)) {
      throw new Error('the fake extension answered something that is not an object');
    }
    return value;
  };
  const through = (mutate: (reply: Record<string, unknown>) => unknown): ExtensionPort => ({ send: async (m, o) => mutate(await replyRecord(fake.send(m, o))), detect: () => fake.detect() });
  const signer = (port: ExtensionPort) => createExtensionBodySigner(port, { adminKeyId: fake.keyId, adminPublicKey: fake.publicKey });
  const ask = (port: ExtensionPort) => (signer(port).signMany as NonNullable<ReturnType<typeof signer>['signMany']>)(items(fake));

  it('returns the results in the order of the items', async () => {
    const results = await ask(through((r) => r));
    expect(results.map((r) => r.kind)).toEqual(['signed', 'sealed']);
  });

  it('a different body than the one proposed: body-changed', async () => {
    const port = through((r) => ({ ...r, results: (r.results as Array<{ kind: string; signed: { body: Record<string, unknown>; signature: string } }>).map((x, i) => (i === 0 ? { ...x, signed: { ...x.signed, body: { ...x.signed.body, version: 99 } } } : x)) }));
    await expect(ask(port)).rejects.toMatchObject({ code: 'body-changed', message: expect.stringContaining('Nothing was signed') });
  });

  it('a signature of another key: bad-signature', async () => {
    const port = through((r) => ({ ...r, results: (r.results as Array<{ kind: string; signed?: { body: unknown; signature: string } }>).map((x) => (x.kind === 'signed' && x.signed !== undefined ? { ...x, signed: { ...x.signed, signature: 'A'.repeat(86) } } : x)) }));
    await expect(ask(port)).rejects.toMatchObject({ code: 'bad-signature', message: expect.stringContaining('Nothing is posted') });
  });

  it('a seal missing from the answer: bad-reply', async () => {
    await expect(ask(through((r) => ({ ...r, results: (r.results as unknown[]).slice(0, 1) })))).rejects.toMatchObject({ code: 'bad-reply' });
  });

  it('a seal where a signature was asked: bad-reply', async () => {
    await expect(ask(through((r) => ({ ...r, results: (r.results as unknown[]).slice().reverse() })))).rejects.toMatchObject({ code: 'bad-reply' });
  });

  it('a sealed document for another machine than asked: bad-reply', async () => {
    const port = through((r) => ({ ...r, results: (r.results as Array<{ kind: string; document?: { body: Record<string, unknown> } }>).map((x) => (x.kind === 'sealed' && x.document !== undefined ? { ...x, document: { ...x.document, body: { ...x.document.body, to: PEERS[1] } } } : x)) }));
    await expect(ask(port)).rejects.toMatchObject({ code: expect.stringMatching(/bad-reply|bad-signature/) });
  });

  it('an extension that only knows protocol 1 says to update it (no per-document fallback)', async () => {
    const old: ExtensionPort = { send: async () => ({ ok: false, code: 'bad-version', field: 'v', message: 'v must be the number 1' }), detect: () => fake.detect() };
    await expect(ask(old)).rejects.toMatchObject({ code: 'rejected', message: expect.stringMatching(/sign-many.*out of date.*Update the extension.*chrome:\/\/extensions.*Nothing was signed/s) });
  });

  it('the message type is known to the protocol list and every send is protocol 2', async () => {
    expect(MESSAGE_TYPES).toContain('sign-many');
    await ask(through((r) => r));
    const sent = fake.received.find((m) => (m as { type?: string }).type === 'sign-many') as { v: number; type: string };
    expect(sent.v).toBe(2);
  });
});
