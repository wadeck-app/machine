import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  buildDocument,
  DOCUMENT_RETENTION_SECONDS,
  documentId,
  keyId,
  newCandidacyRandom,
  NOTICE_RECIPIENTS_SUBJECT_UUID,
  signNoticeRecipients,
  verifyInboxDocument,
  type SignedDocument,
  type SignedNoticeRecipients,
} from '@wadeck-app/machine-core';
import { buildNoticeRecipients } from '@wadeck-app/machine-webcrypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { adminKeyFile, unlockAdminKey } from './admin.js';
import { makeCommands } from './commands.js';
import { retainedDelivery, retryDelivery } from './deliveryRetry.js';
import { startFakeRelay, type FakeRelay } from './fakeRelay.js';
import { readMachine } from './identity.js';
import { exportMachineInfo } from './network.js';
import { noticeRecipientsApply, noticeRecipientsContext, type NoticeRecipientsApplyAnswer, type NoticeRecipientsContextOk } from './noticeRecipientsFromPage.js';
import { noticeRecipientsFile, readNoticeRecipients } from './noticeRecipientsStore.js';
import { createRelayClient, RelayError, type RelayClient } from './relayClient.js';
import { relayAdminFile } from './relayStore.js';
import { cli, makeAdmin, ok, type TestAdmin } from './testing.js';

// Notice recipients from the page (request-notices.md, admin-ui.md). The BROWSER signs the new list and the `notice-recipients` documents for the trusted machines; the
// daemon of the admin machine verifies them against the pinned admin key, installs the list here and delivers like `machine admin notify-to`. It never receives a
// passphrase and signs nothing. Here the page is played with machine-core signing and, at the end, with the real builder of machine-webcrypto.

let root: string;
let adminDir: string;
let relay: FakeRelay;
let admin: TestAdmin;

const nowSeconds = () => Math.floor(Date.now() / 1000);
const dirOf = (name: string) => join(root, name);
const uuidOf = (name: string) => readMachine(dirOf(name)).uuid;
const pass = async () => admin.passphrase;
const yes = async () => 'y';
const STRANGER = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';

async function enroll(name: string): Promise<void> {
  const info = exportMachineInfo(dirOf(name));
  relay.addCandidacy(`cand-${name}`, { name: info.name, hostname: 'h', identityPublicKey: info.identityPublicKey, random: newCandidacyRandom(), uuid: info.uuid });
  const result = await cli(adminDir, ['admin', 'approve', `cand-${name}`, '--relay', relay.url], pass, { ask: yes });
  expect(result.code, result.err).toBe(0);
}

let baseline = 0;
beforeEach(async () => {
  baseline = 0;
  root = mkdtempSync(join(tmpdir(), 'machine-noticepage-'));
  adminDir = dirOf('desktop');
  for (const name of ['desktop', 'laptop', 'server']) {
    mkdirSync(dirOf(name));
    await ok(dirOf(name), ['init', '--name', name]);
  }
  relay = await startFakeRelay();
  admin = makeAdmin(adminDir);
  await ok(adminDir, ['admin', 'login', '87654321', '--full-access', '--relay', relay.url]);
  await enroll('laptop');
  await enroll('server');
  baseline = inboxPuts().length;
});
afterEach(async () => {
  await relay.close();
  rmSync(root, { recursive: true, force: true });
});

const inboxPuts = () => relay.requests.filter((q) => q.method === 'PUT' && /\/inbox\//.test(q.path));
const newPuts = () => inboxPuts().slice(baseline);
const realClient = (): RelayClient => createRelayClient({ baseUrl: relay.url, token: relay.adminToken });
const refusing = (uuids: string[]): RelayClient => {
  const real = realClient();
  return {
    putInboxDocument: async (to: string, document: { body: { id: string } }) => {
      if (uuids.includes(to)) {
        throw new RelayError({ status: 500, message: 'boom' });
      }
      return real.putInboxDocument(to, document);
    },
    deleteMachine: async (uuid: string) => real.deleteMachine(uuid),
  } as unknown as RelayClient;
};
const failure = (answer: { ok: boolean }): { reason: string; message: string } => {
  const a = answer as { ok: boolean; reason?: string; message?: string };
  if (a.ok) {
    throw new Error(`expected a refusal, got ${JSON.stringify(answer)}`);
  }
  return a as { reason: string; message: string };
};
const contextOf = (dir = adminDir): NoticeRecipientsContextOk => {
  const context = noticeRecipientsContext(dir, {}, nowSeconds());
  if (!context.ok) {
    throw new Error(`test: ${context.message}`);
  }
  return context;
};
const applied = (answer: NoticeRecipientsApplyAnswer) => {
  if (!answer.ok) {
    throw new Error(`${answer.reason}: ${answer.message}`);
  }
  return answer;
};
const initial = (): string[] => [uuidOf('desktop')];
const stored = (): string[] | undefined => readNoticeRecipients(adminDir, admin.adminPublicKey)?.body.recipients;

interface PageRun {
  context: NoticeRecipientsContextOk;
  signed: SignedNoticeRecipients;
  documents: SignedDocument[];
  payload: Record<string, unknown>;
}

/** What the page does after one unlock: sign the list, seal one document per trusted peer. */
async function pageSigns(recipients: string[]): Promise<PageRun> {
  const context = contextOf();
  const pair = await unlockAdminKey(adminDir, pass);
  const now = nowSeconds();
  const serial = Math.max(now, (context.current?.body.serial ?? 0) + 1);
  const signed = signNoticeRecipients({ v: 1, adminKeyId: keyId(pair.publicKey), serial, issuedAt: now, recipients: [...recipients].sort() }, pair.privateKeyPkcs8);
  const documents = context.recipients.map((r) =>
    buildDocument(
      {
        kind: 'notice-recipients',
        to: r.body.uuid,
        id: documentId(`v2:notice-recipients:${r.body.uuid}:${signed.body.serial}:${signed.signature}`),
        issuedAt: now,
        expiresAt: now + DOCUMENT_RETENTION_SECONDS,
        payload: signed as never,
        recipientIdentityPublicKey: r.body.identityPublicKey,
      },
      pair.privateKeyPkcs8,
    ),
  );
  return { context, signed, documents, payload: { signed, documents } };
}
const retryOf = (names: string): string => `machine admin notify-to ${names}`;
const unchanged = (before: string[] | undefined) => {
  expect(stored()).toEqual(before);
  expect(newPuts()).toHaveLength(0);
};

describe('noticeRecipientsContext: what the page needs before it asks the passphrase', () => {
  it('the list the approvals signed ([this machine]): this machine first, then the trusted peers, and the registrations of the machines to tell', () => {
    const context = contextOf();
    expect(context.adminMachine).toEqual({ uuid: uuidOf('desktop'), name: 'desktop' });
    expect(context.adminPublicKey).toBe(admin.adminPublicKey);
    expect(context.current?.body.recipients).toEqual(initial());
    expect(context.machines[0]).toEqual({ uuid: uuidOf('desktop'), name: 'desktop' });
    expect(context.machines.map((m) => m.name).sort()).toEqual(['desktop', 'laptop', 'server']);
    expect(context.recipients.map((r) => r.body.name).sort()).toEqual(['laptop', 'server']);
    expect(context.max).toBe(8);
  });

  it('carries the stored list, and leaves a revoked machine out of the machines and the registrations', async () => {
    await cli(adminDir, ['admin', 'notify-to', 'server'], pass, { ask: yes });
    await cli(adminDir, ['admin', 'revoke', 'laptop'], pass, { ask: yes });
    const context = contextOf();
    expect(context.current?.body.recipients).toEqual([uuidOf('server')]);
    expect(context.machines.map((m) => m.name).sort()).toEqual(['desktop', 'server']);
    expect(context.recipients.map((r) => r.body.name)).toEqual(['server']);
  });

  it('refuses a payload with a field and a machine without the admin key, each with the way out', () => {
    expect(failure(noticeRecipientsContext(adminDir, { x: 1 }, nowSeconds())).reason).toBe('bad-payload');
    const noKey = failure(noticeRecipientsContext(dirOf('laptop'), {}, nowSeconds()));
    expect(noKey.reason).toBe('no-admin-key');
    expect(noKey.message).toMatch(/Nothing was signed/);
  });

  it('refuses a machine that holds an admin key file but has no identity (not-initialized) with the fix', async () => {
    const bare = dirOf('bare');
    mkdirSync(bare);
    mkdirSync(dirname(adminKeyFile(bare)), { recursive: true });
    writeFileSync(adminKeyFile(bare), '{}');
    const answer = failure(noticeRecipientsContext(bare, {}, nowSeconds()));
    expect(answer.reason).toBe('not-initialized');
    expect(answer.message).toMatch(/Nothing was signed/);
    expect(failure(await noticeRecipientsApply(bare, { signed: {}, documents: [] }, nowSeconds())).reason).toBe('not-initialized');
  });

  it('refuses a damaged stored list (notice-recipients-invalid) with the fix', async () => {
    await cli(adminDir, ['admin', 'notify-to', 'server'], pass, { ask: yes });
    writeFileSync(noticeRecipientsFile(adminDir), '{ not json');
    const answer = failure(noticeRecipientsContext(adminDir, {}, nowSeconds()));
    expect(answer.reason).toBe('notice-recipients-invalid');
    expect(answer.message).toMatch(/Nothing was signed/);
  });

  it('no list file at all: current is null (the next serial is dated from the page clock)', () => {
    unlinkSync(noticeRecipientsFile(adminDir));
    expect(contextOf().current).toBeNull();
  });

  it('is served by the daemon command of the same name', () => {
    expect(makeCommands(adminDir, 'test', nowSeconds).noticeRecipientsContext({})).toMatchObject({ ok: true, adminMachine: { name: 'desktop' } });
  });
});

describe('noticeRecipientsApply: verify what the page signed, install it here, send it like machine admin notify-to', () => {
  it('installs the list (same file as the CLI) and delivers one sealed document to each other machine, none to this one', async () => {
    const run = await pageSigns([uuidOf('desktop'), uuidOf('server')]);
    const answer = applied(await noticeRecipientsApply(adminDir, run.payload, nowSeconds()));
    expect(answer.failed).toBe(false);
    expect(answer.changed).toBe(true);
    expect(answer.serial).toBe(run.signed.body.serial);
    expect(answer.recipients.map((r) => r.name).sort()).toEqual(['desktop', 'server']);
    expect(answer.retry).toBe(retryOf(answer.recipients.map((r) => r.name).join(' ')));
    expect(readNoticeRecipients(adminDir, admin.adminPublicKey)).toEqual(run.signed);
    expect(answer.machines.map((m) => [m.name, m.state]).sort()).toEqual([
      ['laptop', 'inbox'],
      ['server', 'inbox'],
    ]);
    expect(newPuts()).toHaveLength(2);
    expect(newPuts().map((q) => q.path.includes(uuidOf('desktop')))).not.toContain(true);
    const wanted = documentId(`v2:notice-recipients:${uuidOf('server')}:${run.signed.body.serial}:${run.signed.signature}`);
    const doc = relay.inbox(uuidOf('server')).map((d) => d.document as SignedDocument).find((d) => d.body.id === wanted) as SignedDocument;
    const verified = verifyInboxDocument(doc, { adminPublicKey: admin.adminPublicKey, selfUuid: uuidOf('server'), now: nowSeconds(), identityPrivateKeyPkcs8: readMachine(dirOf('server')).identity.privateKeyPkcs8 });
    expect(verified.ok).toBe(true);
    for (const put of newPuts()) expect(put.authorization).toBe(`Bearer ${relay.adminToken}`);
    expect(JSON.stringify(answer)).not.toContain(relay.adminToken);
  });

  it('is served by the daemon command of the same name', async () => {
    const run = await pageSigns([uuidOf('server')]);
    expect(await makeCommands(adminDir, 'test', nowSeconds).noticeRecipientsApply(run.payload)).toMatchObject({ ok: true, failed: false });
  });

  it('accepts an empty list (parity with the signed-body validator): nobody receives notices', async () => {
    const run = await pageSigns([]);
    const answer = applied(await noticeRecipientsApply(adminDir, run.payload, nowSeconds()));
    expect(answer.recipients).toEqual([]);
    expect(answer.retry).toBe(retryOf('<machine>...'));
    expect(stored()).toEqual([]);
  });

  it('a relay that refuses one machine: the list stands, the machine is named with the retry command, and the page retries WITHOUT a passphrase', async () => {
    const run = await pageSigns([uuidOf('server')]);
    const first = applied(await noticeRecipientsApply(adminDir, run.payload, nowSeconds(), { client: refusing([uuidOf('laptop')]) }));
    expect(first.failed).toBe(true);
    expect(stored()).toEqual([uuidOf('server')]);
    expect(first.text.err).toContain(retryOf('server'));
    expect(first.machines.find((m) => m.name === 'laptop')).toMatchObject({ state: 'failed', code: 'not-stored' });
    expect(retainedDelivery(adminDir, NOTICE_RECIPIENTS_SUBJECT_UUID)?.kind).toBe('notice-recipients');
    const before = inboxPuts().length;
    const second = await retryDelivery(adminDir, { uuid: NOTICE_RECIPIENTS_SUBJECT_UUID }, nowSeconds());
    if (!second.ok) {
      throw new Error(second.message);
    }
    expect(second.failed).toBe(false);
    expect(second.retry).toBe(retryOf('server'));
    expect(inboxPuts().slice(before)).toHaveLength(1);
    expect(second.machines.map((m) => [m.name, m.state]).sort()).toEqual([
      ['laptop', 'inbox'],
      ['server', 'inbox'],
    ]);
    expect(retainedDelivery(adminDir, NOTICE_RECIPIENTS_SUBJECT_UUID)).toBeUndefined();
  });

  it('with no admin relay token the list is installed HERE, the machines that cannot be dialled are named offline with the retry (not a failure), and their documents are kept', async () => {
    const run = await pageSigns([uuidOf('server')]);
    unlinkSync(relayAdminFile(adminDir));
    const down = async () => ({ ok: false as const, code: 'unreachable' as const, cause: 'connect ECONNREFUSED', ms: 1 });
    const answer = applied(await noticeRecipientsApply(adminDir, run.payload, nowSeconds(), { direct: down }));
    expect(answer.failed).toBe(false);
    expect(answer.text.out).toMatch(/not told yet/);
    expect(answer.text.out).toContain(retryOf('server'));
    expect(stored()).toEqual([uuidOf('server')]);
    expect(newPuts()).toHaveLength(0);
    expect(retainedDelivery(adminDir, NOTICE_RECIPIENTS_SUBJECT_UUID)?.items).toHaveLength(2);
  });

  it('a document the page did not send is a failure naming the machine; the list stands', async () => {
    const run = await pageSigns([uuidOf('server')]);
    const answer = applied(await noticeRecipientsApply(adminDir, { ...run.payload, documents: run.documents.slice(0, 1) }, nowSeconds()));
    expect(answer.failed).toBe(true);
    expect(answer.text.err).toMatch(/notice recipients document/);
    expect(answer.machines.filter((m) => m.state === 'failed')).toHaveLength(1);
  });

  it('refuses another shape of payload (bad-payload) and a machine without the admin key (no-admin-key), nothing installed', async () => {
    const run = await pageSigns([uuidOf('server')]);
    expect(failure(await noticeRecipientsApply(adminDir, { ...run.payload, extra: 1 }, nowSeconds())).reason).toBe('bad-payload');
    expect(failure(await noticeRecipientsApply(adminDir, { signed: run.signed }, nowSeconds())).reason).toBe('bad-payload');
    expect(failure(await noticeRecipientsApply(adminDir, { signed: run.signed, documents: 'x' }, nowSeconds())).reason).toBe('bad-payload');
    expect(failure(await noticeRecipientsApply(dirOf('laptop'), run.payload, nowSeconds())).reason).toBe('no-admin-key');
    unchanged(initial());
  });

  it('refuses a damaged stored list (notice-recipients-invalid), nothing delivered', async () => {
    const run = await pageSigns([uuidOf('server')]);
    writeFileSync(noticeRecipientsFile(adminDir), '{ not json');
    expect(failure(await noticeRecipientsApply(adminDir, run.payload, nowSeconds())).reason).toBe('notice-recipients-invalid');
    expect(newPuts()).toHaveLength(0);
  });

  it('refuses a list signed by another admin key, nothing installed or delivered', async () => {
    const run = await pageSigns([uuidOf('server')]);
    mkdirSync(dirOf('other'));
    await ok(dirOf('other'), ['init', '--name', 'other']);
    const other = makeAdmin(dirOf('other'));
    const otherKey = await unlockAdminKey(dirOf('other'), async () => other.passphrase);
    const forged = signNoticeRecipients({ ...run.signed.body, adminKeyId: keyId(otherKey.publicKey) }, otherKey.privateKeyPkcs8);
    const answer = failure(await noticeRecipientsApply(adminDir, { ...run.payload, signed: forged }, nowSeconds()));
    expect(answer.reason).toBe('bad-notice-recipients');
    expect(answer.message).toMatch(/Nothing was installed/);
    unchanged(initial());
  });

  it('refuses a malformed list (more than 8 recipients), nothing installed', async () => {
    const run = await pageSigns([uuidOf('server')]);
    const forged = { body: { ...run.signed.body, recipients: Array.from({ length: 9 }, (_, i) => `00000000-0000-4000-8000-00000000000${i}`) }, signature: run.signed.signature };
    const answer = failure(await noticeRecipientsApply(adminDir, { ...run.payload, signed: forged }, nowSeconds()));
    expect(answer.reason).toBe('bad-notice-recipients');
    expect(answer.message).toMatch(/too many recipients/);
    unchanged(initial());
  });

  it('refuses a recipient that is not this machine or a trusted peer (a stranger, a revoked machine), naming the uuid', async () => {
    const stranger = await pageSigns([STRANGER]);
    const a = failure(await noticeRecipientsApply(adminDir, stranger.payload, nowSeconds()));
    expect(a.reason).toBe('bad-notice-recipients');
    expect(a.message).toContain(STRANGER);
    unchanged(initial());
    const gone = uuidOf('laptop');
    const run = await pageSigns([gone]);
    await cli(adminDir, ['admin', 'revoke', 'laptop'], pass, { ask: yes });
    baseline = inboxPuts().length;
    const b = failure(await noticeRecipientsApply(adminDir, run.payload, nowSeconds()));
    expect(b.reason).toBe('bad-notice-recipients');
    expect(b.message).toContain(gone);
    expect(newPuts()).toHaveLength(0);
  });

  it('refuses a list that does not replace the stored one (stale), and a replay of the same list', async () => {
    const stale = await pageSigns([uuidOf('server')]);
    await cli(adminDir, ['admin', 'notify-to', 'laptop'], pass, { ask: yes });
    baseline = inboxPuts().length;
    const old = failure(await noticeRecipientsApply(adminDir, stale.payload, nowSeconds()));
    expect(old.reason).toBe('stale-notice-recipients');
    expect(old.message).toMatch(/[Rr]eload the page/);
    expect(stored()).toEqual([uuidOf('laptop')]);
    expect(newPuts()).toHaveLength(0);
    const fresh = await pageSigns([uuidOf('server')]);
    applied(await noticeRecipientsApply(adminDir, fresh.payload, nowSeconds()));
    baseline = inboxPuts().length;
    expect(failure(await noticeRecipientsApply(adminDir, fresh.payload, nowSeconds())).reason).toBe('stale-notice-recipients');
    expect(newPuts()).toHaveLength(0);
  });

  it('refuses a document with another id, for a stranger, for this machine, of another kind or a duplicate', async () => {
    const run = await pageSigns([uuidOf('server')]);
    const original = run.documents[0] as SignedDocument;
    const tampered = { ...original, body: { ...original.body, id: 'AAAAAAAAAAAAAAAAAAAAAA' } };
    expect(failure(await noticeRecipientsApply(adminDir, { ...run.payload, documents: [tampered] }, nowSeconds())).reason).toBe('bad-document');
    const stranger = { ...original, body: { ...original.body, to: STRANGER } };
    expect(failure(await noticeRecipientsApply(adminDir, { ...run.payload, documents: [stranger] }, nowSeconds())).reason).toBe('bad-document');
    expect(failure(await noticeRecipientsApply(adminDir, { ...run.payload, documents: [original, original] }, nowSeconds())).reason).toBe('bad-document');
    const otherKind = { ...original, body: { ...original.body, kind: 'revocation' } };
    expect(failure(await noticeRecipientsApply(adminDir, { ...run.payload, documents: [otherKind] }, nowSeconds())).reason).toBe('bad-document');
    const adminDoc = { ...original, body: { ...original.body, to: uuidOf('desktop') } };
    expect(failure(await noticeRecipientsApply(adminDir, { ...run.payload, documents: [adminDoc] }, nowSeconds())).reason).toBe('bad-document');
    unchanged(initial());
  });
});

describe('noticeRecipientsApply with the real page builder (machine-webcrypto buildNoticeRecipients)', () => {
  it('what the page builds is accepted, installed and delivered as is, twice (the second replaces the first)', async () => {
    const pair = await unlockAdminKey(adminDir, pass);
    const key = await crypto.subtle.importKey('pkcs8', pair.privateKeyPkcs8 as BufferSource, 'Ed25519', false, ['sign']);
    for (const names of [['desktop', 'server'], ['laptop']]) {
      const context = contextOf();
      const built = await buildNoticeRecipients({
        adminPrivateKey: key,
        adminPublicKey: pair.publicKey,
        adminUuid: context.adminMachine.uuid,
        current: context.current,
        recipients: names.map(uuidOf),
        machines: context.machines,
        registrations: context.recipients,
        now: nowSeconds(),
      });
      expect(built.failures).toEqual([]);
      const answer = applied(await noticeRecipientsApply(adminDir, { signed: built.signed, documents: built.documents }, nowSeconds()));
      expect(answer.failed).toBe(false);
    }
    expect(stored()).toEqual([uuidOf('laptop')]);
  });
});
