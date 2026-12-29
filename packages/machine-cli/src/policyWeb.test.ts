import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildDocument, buildRequestNotice, DOCUMENT_DOMAIN, documentId, generateSigningKeyPair, keyId, nextPolicyBody, parseDeliveryFailure, parseJsonObject, type PolicyBody, signDocument, type SignedDocument, type SignedPolicy, signNoticeRecipients, signPolicy, verifyInboxDocument } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { adminKeyFile, unlockAdminKey } from './admin.js';
import { startFakeRelay, type FakeRelay } from './fakeRelay.js';
import { readMachine } from './identity.js';
import { adminIdentity, adminKeyText, allowContext, submitPolicy, type SubmitOptions } from './policyWeb.js';
import { policyPendingFile, readPendingPolicy, readPolicyRecord, recordPending } from './adminAllow.js';
import { adminRelayAccess } from './distribute.js';
import { keepForRetry, retainedDelivery, retryDelivery } from './deliveryRetry.js';
import type { DirectDelivery } from './directDelivery.js';
import { readNoticeSent } from './noticeRecipientsSent.js';
import { noticesFile, readNotices, recordNotice } from './noticesStore.js';
import { noticeRecipientsFile, readNoticeRecipients } from './noticeRecipientsStore.js';
import { acknowledgePending, cli, fakeTiming, ok } from './testing.js';
import { FileAuditLog } from './stores.js';
import { createRelayClient, RelayError, type RelayClient } from './relayClient.js';

// The daemon side of the Allow button of the Requests page (decision 76). The BROWSER signs; these tests sign with machine-core (the browser
// package is proven byte for byte equal to it in machine-webcrypto/policyEdit.test.ts) and check what the daemon refuses and what it stores.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const MACHINE_CODE = '12345678';
const SECOND_CODE = '22223333';
const ADMIN_CODE = '87654321';
const yes = async () => 'y';
const now = () => Math.floor(Date.now() / 1000);

let root: string;
let a: string;
let b: string;
let relay: FakeRelay;
let passphrase: string;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-policyweb-'));
  a = join(root, 'a');
  b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
  relay = await startFakeRelay({ code: MACHINE_CODE, moreCodes: [SECOND_CODE], adminCode: ADMIN_CODE });
});
afterEach(async () => {
  await relay.close();
  rmSync(root, { recursive: true, force: true });
});

/** The admin machine "desktop" and a second machine "laptop", both enrolled through the fake relay. */
async function twoMachines(): Promise<void> {
  await ok(a, ['init', '--name', 'desktop']);
  const init = await ok(a, ['admin', 'init', '--generate']);
  passphrase = /passphrase[^\n]*\n\s*([A-Z0-9 -]{20,})/i.exec(init.err)?.[1]?.trim() ?? '';
  await ok(a, ['admin', 'login', ADMIN_CODE, '--full-access', '--relay', relay.url]);
  const first = await cli(a, ['join', MACHINE_CODE, '--relay', relay.url], async () => passphrase, { timing: fakeTiming() });
  expect(first.code, first.err).toBe(0);
  await ok(b, ['init', '--name', 'laptop']);
  await ok(b, ['join', SECOND_CODE, '--relay', relay.url, '--no-wait']);
  const approved = await cli(a, ['admin', 'approve', '--relay', relay.url], async () => passphrase, { ask: yes });
  expect(approved.code, approved.err).toBe(0);
  const joined = await cli(b, ['join', '--resume'], undefined, { timing: fakeTiming(), ask: yes });
  expect(joined.code, joined.err).toBe(0);
}

/** What the page does after the passphrase: next body from the context, signature, inbox document. Same rules as the browser build. */
async function browserSigns(machine: string, command: string, opts: { current?: SignedPolicy | null; edit?: 'allow' | 'remove'; shell?: string } = {}): Promise<{ policy: SignedPolicy; document: SignedDocument; body: PolicyBody }> {
  const context = allowContext(a, { machine }, now());
  if (!context.ok) {
    throw new Error(`context: ${context.message}`);
  }
  const pair = await unlockAdminKey(a, async () => passphrase);
  const current = opts.current === undefined ? context.current : opts.current;
  const change = opts.edit === 'remove' ? ({ kind: 'remove', command } as const) : ({ kind: 'allow', entry: { shell: (opts.shell ?? SHELL) as 'cmd', command } } as const);
  const edit = nextPolicyBody(current?.body, { target: context.target.uuid, adminKeyId: context.adminKeyId, now: now() }, change);
  if (!edit.changed) {
    throw new Error(`no change: ${edit.reason}`);
  }
  const policy = signPolicy(edit.body, pair.privateKeyPkcs8);
  // Sealed to the identity key of the target that the context gave (decision 78): the daemon cannot open it, the target can.
  const recipient = context.target.identityPublicKey;
  if (recipient === undefined) {
    throw new Error('context: no identity key for the target');
  }
  const document = buildDocument(
    { kind: 'policy', to: policy.body.target, id: documentId(`v2:policy:${policy.body.target}:${policy.body.version}:${policy.signature}`), issuedAt: policy.body.issuedAt, expiresAt: Math.min(policy.body.issuedAt + 30 * 86400, policy.body.notAfter), payload: policy as never, recipientIdentityPublicKey: recipient },
    pair.privateKeyPkcs8,
  );
  return { policy, document, body: edit.body };
}

/** Mode local on machine a: a valid mode file (the public key of a local policy key). */
function makeLocal(): void {
  const pair = generateSigningKeyPair();
  writeFileSync(join(a, 'policy-mode.json'), JSON.stringify({ v: 1, mode: 'local', localPublicKey: pair.publicKey, localKeyId: keyId(pair.publicKey), since: 1 }));
}

const policyDocs = (uuid: string) => relay.inbox(uuid).filter((d) => (d.document as unknown as { body: { kind: string } }).body.kind === 'policy');

describe('adminKeyText: the encrypted admin key file for the page', () => {
  it('serves the file as it is on disk (encrypted, passphrase hint included) and never anything else', async () => {
    await twoMachines();
    const answer = adminKeyText(a);
    expect(answer.ok).toBe(true);
    if (!answer.ok) {
      return;
    }
    const onDisk = readFileSync(join(a, '_secrets_', 'admin.key.json'), 'utf8');
    expect(answer.file).toBe(onDisk);
    const parsed = parseJsonObject(answer.file, 'the parsed JSON');
    expect(Object.keys(parsed).sort()).toEqual(expect.arrayContaining(['cipher', 'ciphertext', 'kdf', 'publicKey', 'v']));
  });

  it('says there is no admin key here, and what to do', async () => {
    await ok(b, ['init', '--name', 'laptop']);
    const answer = adminKeyText(b);
    expect(answer).toMatchObject({ ok: false, reason: 'no-admin-key' });
    expect((answer as { message: string }).message).toMatch(/machine admin init|machine that holds the admin key/);
  });

  it('refuses to serve a file that is not an encrypted admin key (a plain private key must never leave the disk)', async () => {
    await twoMachines();
    writeFileSync(join(a, '_secrets_', 'admin.key.json'), JSON.stringify({ v: 1, publicKey: 'x', privateKey: 'AAAA' }));
    const answer = adminKeyText(a);
    expect(answer).toMatchObject({ ok: false, reason: 'key-file-invalid' });
    expect(JSON.stringify(answer)).not.toContain('AAAA');
  });

  it('refuses a damaged (non JSON) file with the file name and the fix', async () => {
    await twoMachines();
    writeFileSync(join(a, '_secrets_', 'admin.key.json'), 'not json');
    const answer = adminKeyText(a);
    expect(answer).toMatchObject({ ok: false, reason: 'key-file-invalid' });
    expect((answer as { message: string }).message).toMatch(/admin\.key\.json.*Copy the admin key file again from another machine/s);
  });
});

// MACH-242: pairing the signer extension needs the pinned admin key only; it must not depend on the policy mode (allowContext refuses a machine in mode local).
describe('adminIdentity: the pinned admin key, for pairing the signer extension', () => {
  it('answers the pinned key id and public key, also on a machine in policy mode local', async () => {
    await twoMachines();
    const admin = adminIdentity(a);
    expect(admin).toMatchObject({ ok: true });
    makeLocal();
    expect(adminIdentity(a)).toEqual(admin);
    expect(JSON.stringify(admin)).not.toMatch(/allow list|nothing was signed/i);
  });

  it('a machine without the admin key says so and points to the machine that holds it', async () => {
    await ok(b, ['init', '--name', 'laptop']);
    const answer = adminIdentity(b);
    expect(answer).toMatchObject({ ok: false, reason: 'no-admin-key' });
    expect((answer as { message: string }).message).toMatch(/holds the admin key/);
  });
});

describe('allowContext: what the page needs before it asks the passphrase', () => {
  it('for this machine (the admin machine): no policy yet, installed here, nothing else needed', async () => {
    await twoMachines();
    const context = allowContext(a, { machine: readMachine(a).uuid }, now());
    expect(context).toMatchObject({ ok: true, toSelf: true, policyMode: 'admin', current: null, delivery: 'install', target: { name: 'desktop' } });
    expect((context as { adminKeyId: string }).adminKeyId).toMatch(/^[0-9a-f]{32}$/);
  });

  it('for a peer: the policy recorded here (verified), delivered through the relay inbox', async () => {
    await twoMachines();
    const first = await browserSigns('laptop', 'echo one');
    expect((await submitPolicy(a, { policy: first.policy, document: first.document }, now())).ok).toBe(true);
    // Stored in the relay inbox is not an acknowledgement: it is the cache only once the target confirmed it.
    expect((allowContext(a, { machine: 'laptop' }, now()) as { current: unknown }).current).toBeNull();
    acknowledgePending(a);
    const context = allowContext(a, { machine: 'laptop' }, now());
    expect(context).toMatchObject({ ok: true, toSelf: false, delivery: 'inbox', target: { name: 'laptop' } });
    expect((context as { current: SignedPolicy }).current).toEqual(first.policy);
  });

  it('gives the identity key of the target (from the registration this admin holds): the page seals the inbox document to it', async () => {
    await twoMachines();
    expect(allowContext(a, { machine: 'laptop' }, now())).toMatchObject({ ok: true, target: { name: 'laptop', identityPublicKey: readMachine(b).identity.publicKey } });
    expect(allowContext(a, { machine: readMachine(a).uuid }, now())).toMatchObject({ ok: true, target: { name: 'desktop', identityPublicKey: readMachine(a).identity.publicKey } });
  });

  it('for a peer without the admin relay token: the context is served (the policy goes directly, or is recorded and named offline), not refused', async () => {
    await twoMachines();
    rmSync(join(a, '_secrets_', 'relay-admin.json'));
    const context = allowContext(a, { machine: 'laptop' }, now());
    expect(context).toMatchObject({ ok: true, delivery: 'inbox' });
  });

  it('an unknown machine is named as such, with `machine list`', async () => {
    await twoMachines();
    const context = allowContext(a, { machine: 'nothere' }, now());
    expect(context).toMatchObject({ ok: false, reason: 'unknown-machine' });
    expect((context as { message: string }).message).toMatch(/nothere/);
  });

  it('a machine without the admin key says so and points to the admin machine', async () => {
    await twoMachines();
    // Enrolled through an approver that holds the key file, b received an encrypted copy (admin-key-distribution.md WP2): remove it to be a machine without one.
    rmSync(adminKeyFile(b));
    const context = allowContext(b, { machine: readMachine(b).uuid }, now());
    expect(context).toMatchObject({ ok: false, reason: 'no-admin-key' });
    expect((context as { message: string }).message).toMatch(/holds the admin key/);
  });

  it('a machine in policy mode local points to `machine policy allow` on that machine', async () => {
    await twoMachines();
    makeLocal();
    const context = allowContext(a, { machine: readMachine(a).uuid }, now());
    expect(context).toMatchObject({ ok: false, reason: 'mode-local' });
    expect((context as { message: string }).message).toMatch(/machine policy allow/);
  });

  it('a policy recorded here that does not match the admin key is reported, not used as a base', async () => {
    await twoMachines();
    mkdirSync(join(a, 'policies'), { recursive: true });
    writeFileSync(join(a, 'policies', `${readMachine(b).uuid}.json`), '{"nope":1}');
    const context = allowContext(a, { machine: 'laptop' }, now());
    expect(context).toMatchObject({ ok: false, reason: 'policy-record-invalid' });
    expect((context as { message: string }).message).toMatch(/only a copy of what the target holds/);
  });

  it('a bad request names the field', () => {
    expect(allowContext(a, {}, now())).toMatchObject({ ok: false, reason: 'bad-payload' });
  });
});

describe('submitPolicy: the signed document the browser produced', () => {
  it('this machine: verifies, installs it (machine status shows the version) and records it like `admin allow` does', async () => {
    await twoMachines();
    const self = readMachine(a).uuid;
    const signed = await browserSigns(self, 'echo mine');
    const answer = await submitPolicy(a, { policy: signed.policy }, now());
    expect(answer).toMatchObject({ ok: true, delivery: 'installed', version: 1, target: { name: 'desktop' } });
    expect(JSON.parse((await ok(a, ['status', '--json'])).out)).toMatchObject({ policyVersion: 1 });
    expect(readPolicyRecord(a, self, JSON.parse(readFileSync(join(a, 'admin.json'), 'utf8')).adminPublicKey)?.body.version).toBe(1);
    // The next edit of the page starts from what is installed.
    const next = await browserSigns(self, 'echo again');
    expect(next.body.version).toBe(2);
    expect((await submitPolicy(a, { policy: next.policy }, now())).ok).toBe(true);
    expect(JSON.parse((await ok(a, ['status', '--json'])).out)).toMatchObject({ policyVersion: 2 });
  });

  it('a peer: stores the policy document in its relay inbox exactly like `machine admin allow`, and the peer installs it', async () => {
    await twoMachines();
    const signed = await browserSigns('laptop', 'echo hello');
    const answer = await submitPolicy(a, { policy: signed.policy, document: signed.document }, now());
    expect(answer).toMatchObject({ ok: true, delivery: 'inbox', version: 1, target: { name: 'laptop' } });
    // No direct attempt was made (a caller without it): the inbox is said as it is, with the real cadence of the target.
    expect(answer).toMatchObject({ deliveryText: { tone: 'warning', text: 'Stored in the relay inbox of laptop: it installs it at its next poll (within 60 s, or 5 s while it holds a request)' } });
    const docs = policyDocs(readMachine(b).uuid);
    expect(docs).toHaveLength(1);
    expect(docs[0]?.document).toEqual(signed.document);
    // Sealed: the relay (and this daemon) cannot read the entries, the target opens it with its identity key and finds the policy that was signed.
    expect(JSON.stringify(docs[0]?.document)).not.toContain('echo hello');
    const opened = verifyInboxDocument(docs[0]?.document, { adminPublicKey: JSON.parse(readFileSync(join(a, 'admin.json'), 'utf8')).adminPublicKey, selfUuid: readMachine(b).uuid, now: now(), identityPrivateKeyPkcs8: readMachine(b).identity.privateKeyPkcs8 });
    expect(opened.ok && opened.kind === 'policy' ? opened.policy : undefined).toEqual(signed.policy);
    // The target accepts it as it is: signature, target, base version.
    const file = join(root, 'v1.json');
    writeFileSync(file, JSON.stringify(signed.policy));
    expect((await cli(b, ['policy', 'install', file])).code).toBe(0);
    expect(JSON.parse((await ok(b, ['status', '--json'])).out)).toMatchObject({ policyVersion: 1 });
  });

  it('sending the same document again is not an error: the relay already holds it', async () => {
    await twoMachines();
    const signed = await browserSigns('laptop', 'echo hello');
    await submitPolicy(a, { policy: signed.policy, document: signed.document }, now());
    const again = await submitPolicy(a, { policy: signed.policy, document: signed.document }, now());
    // The fake relay takes the same bytes again without a conflict (the real one may answer `id_conflict`, which is reported as alreadyThere).
    expect(again).toMatchObject({ ok: true, delivery: 'inbox' });
    expect(policyDocs(readMachine(b).uuid)).toHaveLength(1);
  });

  it('a relay that answers id_conflict already holds the document: reported as alreadyThere', async () => {
    await twoMachines();
    const signed = await browserSigns('laptop', 'echo hello');
    const conflict = { ...createRelayClient({ baseUrl: relay.url, token: 'x' }), putInboxDocument: async () => { throw new RelayError({ status: 409, code: 'id_conflict', message: 'conflict' }); } } as RelayClient;
    expect(await submitPolicy(a, { policy: signed.policy, document: signed.document }, now(), { client: conflict })).toMatchObject({ ok: true, delivery: 'inbox', alreadyThere: true });
  });

  it('this machine: submitting the very policy that is installed (page clicked twice) is not an error and changes nothing', async () => {
    await twoMachines();
    const signed = await browserSigns(readMachine(a).uuid, 'echo mine');
    expect((await submitPolicy(a, { policy: signed.policy }, now())).ok).toBe(true);
    expect(await submitPolicy(a, { policy: signed.policy }, now())).toMatchObject({ ok: true, delivery: 'installed', alreadyThere: true, version: 1 });
  });

  it('refuses a policy signed by another key (nothing is stored, nothing is sent)', async () => {
    await twoMachines();
    const signed = await browserSigns('laptop', 'echo hello');
    const other = generateSigningKeyPair();
    const forged = signPolicy(signed.body, other.privateKeyPkcs8);
    const answer = await submitPolicy(a, { policy: forged, document: signed.document }, now());
    expect(answer).toMatchObject({ ok: false, reason: 'bad-signature' });
    expect((answer as { message: string }).message).toMatch(/admin key pinned on this machine/);
    expect(policyDocs(readMachine(b).uuid)).toHaveLength(0);
    expect(() => readFileSync(join(a, 'policies', `${readMachine(b).uuid}.json`))).toThrow();
  });

  it('refuses a stale base: the policy changed since the page read it (compare-and-set), and says to reload', async () => {
    await twoMachines();
    const stale = await browserSigns('laptop', 'echo one');
    const fresh = await browserSigns('laptop', 'echo two');
    expect((await submitPolicy(a, { policy: fresh.policy, document: fresh.document }, now())).ok).toBe(true);
    acknowledgePending(a);
    const answer = await submitPolicy(a, { policy: stale.policy, document: stale.document }, now());
    expect(answer).toMatchObject({ ok: false, reason: 'stale-base' });
    expect((answer as { message: string }).message).toMatch(/version 1.*reload/s);
    expect(policyDocs(readMachine(b).uuid)).toHaveLength(1);
  });

  it('refuses a policy for a machine that is not a trusted peer', async () => {
    await twoMachines();
    const signed = await browserSigns('laptop', 'echo hello');
    const pair = await unlockAdminKey(a, async () => passphrase);
    const stranger = signPolicy({ ...signed.body, target: '33333333-3333-4333-8333-333333333333' }, pair.privateKeyPkcs8);
    const answer = await submitPolicy(a, { policy: stranger, document: signed.document }, now());
    expect(answer).toMatchObject({ ok: false, reason: 'unknown-machine' });
  });

  it('refuses a document that does not carry this policy, or is addressed to someone else, or is not signed by the admin', async () => {
    await twoMachines();
    const one = await browserSigns('laptop', 'echo one');
    const two = await browserSigns('laptop', 'echo two');
    expect(await submitPolicy(a, { policy: one.policy, document: two.document }, now())).toMatchObject({ ok: false, reason: 'bad-document' });
    expect(await submitPolicy(a, { policy: one.policy }, now())).toMatchObject({ ok: false, reason: 'bad-document' });
    const tampered = { ...one.document, body: { ...one.document.body, to: readMachine(a).uuid } };
    expect(await submitPolicy(a, { policy: one.policy, document: tampered as SignedDocument }, now())).toMatchObject({ ok: false, reason: 'bad-document' });
    expect(policyDocs(readMachine(b).uuid)).toHaveLength(0);
  });

  it('refuses a plaintext (version 1) document and a sealed one bound to another id, with the reason and nothing sent', async () => {
    await twoMachines();
    const one = await browserSigns('laptop', 'echo one');
    const pair = await unlockAdminKey(a, async () => passphrase);
    // A document signed with the old clear envelope (what an old page would build): refused, the relay must never carry the entries in clear.
    const clear = { v: 1, kind: 'policy', to: one.policy.body.target, id: one.document.body.id, issuedAt: one.policy.body.issuedAt, expiresAt: one.document.body.expiresAt, payload: one.policy };
    const plain = { body: clear, signature: signDocument(DOCUMENT_DOMAIN, clear as never, pair.privateKeyPkcs8) };
    const plainAnswer = await submitPolicy(a, { policy: one.policy, document: plain }, now());
    expect(plainAnswer).toMatchObject({ ok: false, reason: 'bad-document' });
    expect((plainAnswer as { message: string }).message).toMatch(/plaintext/);
    // Sealed and signed by the admin, but its id is not the one of this policy: it cannot be the document that carries it.
    const other = buildDocument(
      { kind: 'policy', to: one.policy.body.target, id: documentId('something else'), issuedAt: one.policy.body.issuedAt, expiresAt: one.document.body.expiresAt, payload: one.policy as never, recipientIdentityPublicKey: readMachine(b).identity.publicKey },
      pair.privateKeyPkcs8,
    );
    const otherAnswer = await submitPolicy(a, { policy: one.policy, document: other }, now());
    expect(otherAnswer).toMatchObject({ ok: false, reason: 'bad-document' });
    expect((otherAnswer as { message: string }).message).toMatch(/does not carry the policy/);
    expect(policyDocs(readMachine(b).uuid)).toHaveLength(0);
  });

  it('a relay that refuses is reported with the exact command that finishes the job; the policy stays recorded', async () => {
    await twoMachines();
    const signed = await browserSigns('laptop', 'echo hello');
    const dead = createRelayClient({ baseUrl: 'http://127.0.0.1:9', token: 'x' });
    const answer = await submitPolicy(a, { policy: signed.policy, document: signed.document }, now(), { client: dead });
    expect(answer).toMatchObject({ ok: false, reason: 'relay-error', recorded: true });
    expect((answer as { message: string }).message).toMatch(/machine admin resend --policy .*policies/);
    // Signed and recorded as PENDING (not in force, never a base): the cache stays empty.
    expect(readPendingPolicy(a, readMachine(b).uuid, JSON.parse(readFileSync(join(a, 'admin.json'), 'utf8')).adminPublicKey)?.body.version).toBe(1);
    expect(readPolicyRecord(a, readMachine(b).uuid, JSON.parse(readFileSync(join(a, 'admin.json'), 'utf8')).adminPublicKey)).toBeUndefined();
  });

  it('mode local on this machine: an admin signature is refused with the right command', async () => {
    await twoMachines();
    const self = readMachine(a).uuid;
    const signed = await browserSigns(self, 'echo mine');
    makeLocal();
    const answer = await submitPolicy(a, { policy: signed.policy }, now());
    expect(answer).toMatchObject({ ok: false, reason: 'mode-local' });
  });

  it('removing an entry works through the same path', async () => {
    await twoMachines();
    const first = await browserSigns('laptop', 'echo one');
    await submitPolicy(a, { policy: first.policy, document: first.document }, now());
    acknowledgePending(a);
    const removal = await browserSigns('laptop', 'echo one', { edit: 'remove' });
    expect(removal.body.defaults).toEqual([]);
    expect(await submitPolicy(a, { policy: removal.policy, document: removal.document }, now())).toMatchObject({ ok: true, version: 2 });
  });

  it('a malformed payload says what was expected, and never echoes it', async () => {
    await twoMachines();
    const answer = await submitPolicy(a, { policy: { body: { secret: 'S3CRET' }, signature: 'x' } }, now());
    expect(answer).toMatchObject({ ok: false, reason: 'bad-payload' });
    expect(JSON.stringify(answer)).not.toContain('S3CRET');
    expect(await submitPolicy(a, undefined, now())).toMatchObject({ ok: false, reason: 'bad-payload' });
  });
});

describe('the Allow button also sends the list of notice recipients (request-notices.md)', () => {
  const adminPublicKey = () => JSON.parse(readFileSync(join(a, 'admin.json'), 'utf8')).adminPublicKey as string;
  const listsOf = (dir: string) =>
    relay
      .inbox(readMachine(dir).uuid)
      .map((d) => verifyInboxDocument(d.document, { adminPublicKey: adminPublicKey(), selfUuid: readMachine(dir).uuid, now: now(), identityPrivateKeyPkcs8: readMachine(dir).identity.privateKeyPkcs8 }))
      .flatMap((v) => (v.ok && v.kind === 'notice-recipients' ? [v.noticeRecipients] : []));

  /** What the page sends for the list: the stored one when the context carries it, else a new one for [this machine]; sealed to the target. */
  async function browserSignsList(machine: string, over: { signer?: Uint8Array; recipients?: string[]; serial?: number; id?: string } = {}) {
    const context = allowContext(a, { machine }, now());
    if (!context.ok || context.noticeRecipients === undefined) {
      throw new Error(`context without a list: ${JSON.stringify(context)}`);
    }
    const pair = await unlockAdminKey(a, async () => passphrase);
    const signer = over.signer ?? pair.privateKeyPkcs8;
    const stored = context.noticeRecipients.current;
    const signed =
      stored !== null && over.recipients === undefined && over.serial === undefined && over.signer === undefined
        ? stored
        : signNoticeRecipients({ v: 1, adminKeyId: context.adminKeyId, serial: over.serial ?? Math.max(now(), (stored?.body.serial ?? 0) + 1), issuedAt: now(), recipients: over.recipients ?? [context.noticeRecipients.selfUuid] }, signer);
    const to = context.target.uuid;
    const document = buildDocument(
      { kind: 'notice-recipients', to, id: over.id ?? documentId(`v2:notice-recipients:${to}:${signed.body.serial}:${signed.signature}`), issuedAt: now(), expiresAt: now() + 30 * 86400, payload: signed as never, recipientIdentityPublicKey: context.target.identityPublicKey },
      pair.privateKeyPkcs8,
    );
    return { signed, document };
  }

  it('the context of a peer carries the stored list (or null) and this machine; the context of this machine carries none', async () => {
    await twoMachines();
    const peer = allowContext(a, { machine: 'laptop' }, now());
    expect(peer).toMatchObject({ ok: true, noticeRecipients: { selfUuid: readMachine(a).uuid } });
    expect((peer as { noticeRecipients: { current: { body: { recipients: string[] } } } }).noticeRecipients.current.body.recipients).toEqual([readMachine(a).uuid]);
    expect(allowContext(a, { machine: readMachine(a).uuid }, now())).not.toHaveProperty('noticeRecipients');
    rmSync(noticeRecipientsFile(a));
    expect(allowContext(a, { machine: 'laptop' }, now())).toMatchObject({ ok: true, noticeRecipients: { current: null } });
  });

  it('a damaged stored list is reported before any passphrase, with the fix', async () => {
    await twoMachines();
    writeFileSync(noticeRecipientsFile(a), '{not json');
    const context = allowContext(a, { machine: 'laptop' }, now());
    expect(context).toMatchObject({ ok: false, reason: 'notice-recipients-invalid' });
    expect((context as { message: string }).message).toMatch(/notice-recipients\.json.*Delete it/);
  });

  it('with the stored list: the policy and the list are both in the inbox of the target, and the sent record says so', async () => {
    await twoMachines();
    const signed = await browserSigns('laptop', 'echo hello');
    const list = await browserSignsList('laptop');
    const answer = await submitPolicy(a, { policy: signed.policy, document: signed.document, noticeRecipients: list }, now());
    // The approval already put this very list (same id) in the inbox of the laptop, which has not read it: the relay says so.
    expect(answer).toMatchObject({ ok: true, delivery: 'inbox', noticeRecipients: 'already-there' });
    expect(listsOf(b).some((l) => l.signature === list.signed.signature)).toBe(true);
    expect(readNoticeSent(a)[readMachine(b).uuid]?.sent).toMatchObject({ serial: list.signed.body.serial, stored: true });
  });

  it('without any stored list: the page signed one for this machine, the daemon stores it as the list of this admin machine and sends it', async () => {
    await twoMachines();
    rmSync(noticeRecipientsFile(a));
    const signed = await browserSigns('laptop', 'echo hello');
    // A serial apart from the one the approval signed in the same second (same content, same id: the relay would answer already-there).
    const list = await browserSignsList('laptop', { serial: now() + 7, recipients: [readMachine(a).uuid] });
    expect(list.signed.body.recipients).toEqual([readMachine(a).uuid]);
    const answer = await submitPolicy(a, { policy: signed.policy, document: signed.document, noticeRecipients: list }, now());
    expect(answer).toMatchObject({ ok: true, noticeRecipients: 'sent' });
    expect(readNoticeRecipients(a, adminPublicKey())?.signature).toBe(list.signed.signature);
    expect(listsOf(b).some((l) => l.signature === list.signed.signature)).toBe(true);
  });

  it('refuses a list not signed by the pinned admin key, before anything is stored or sent (the policy neither)', async () => {
    await twoMachines();
    const signed = await browserSigns('laptop', 'echo hello');
    const list = await browserSignsList('laptop', { signer: generateSigningKeyPair().privateKeyPkcs8 });
    const answer = await submitPolicy(a, { policy: signed.policy, document: signed.document, noticeRecipients: list }, now());
    expect(answer).toMatchObject({ ok: false, reason: 'bad-notice-recipients' });
    expect((answer as { message: string }).message).toMatch(/Nothing was stored or sent/);
    expect(policyDocs(readMachine(b).uuid)).toHaveLength(0);
    expect(readPolicyRecord(a, readMachine(b).uuid, adminPublicKey())).toBeUndefined();
  });

  it('refuses a document that does not carry that list, an older list than the stored one, and unknown fields', async () => {
    await twoMachines();
    const signed = await browserSigns('laptop', 'echo hello');
    const wrongId = await browserSignsList('laptop', { id: documentId('something else') });
    expect(await submitPolicy(a, { policy: signed.policy, document: signed.document, noticeRecipients: wrongId }, now())).toMatchObject({ ok: false, reason: 'bad-notice-recipients' });
    const older = await browserSignsList('laptop', { serial: 5, recipients: [readMachine(a).uuid] });
    expect(await submitPolicy(a, { policy: signed.policy, document: signed.document, noticeRecipients: older }, now())).toMatchObject({ ok: false, reason: 'stale-notice-recipients' });
    const list = await browserSignsList('laptop');
    expect(await submitPolicy(a, { policy: signed.policy, document: signed.document, noticeRecipients: { ...list, passphrase: 'x' } }, now())).toMatchObject({ ok: false, reason: 'bad-payload' });
    expect(policyDocs(readMachine(b).uuid)).toHaveLength(0);
  });

  it('a relay that refuses only the list: the policy went through, the answer says the list did not, with the command', async () => {
    await twoMachines();
    const signed = await browserSigns('laptop', 'echo hello');
    const list = await browserSignsList('laptop');
    const real = (adminRelayAccess(a) as NonNullable<ReturnType<typeof adminRelayAccess>>).client;
    const client = {
      ...real,
      putInboxDocument: async (to: string, document: SignedDocument) => {
        if (document.body.kind === 'notice-recipients') {
          throw new RelayError({ status: 503, code: 'unavailable', message: 'the relay is down' });
        }
        return real.putInboxDocument(to, document);
      },
    } as unknown as RelayClient;
    const answer = await submitPolicy(a, { policy: signed.policy, document: signed.document, noticeRecipients: list }, now(), { client });
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true, noticeRecipients: 'failed' });
    expect((answer as { noticeRecipientsMessage: string }).noticeRecipientsMessage).toMatch(/machine admin notify-to/);
    expect(policyDocs(readMachine(b).uuid)).toHaveLength(1);
    expect(readNoticeSent(a)[readMachine(b).uuid]?.sent).toMatchObject({ stored: false });
  });

  describe('direct delivery first (decision 86)', () => {
    const delivered = (sent: SignedDocument[], outcome: 'installed' | 'already-installed' = 'installed'): DirectDelivery => async (_to, document) => {
      sent.push(document);
      return { ok: true, outcome, ms: 412 };
    };
    const unreachable = (sent: SignedDocument[]): DirectDelivery => async (_to, document) => {
      sent.push(document);
      return { ok: false, code: 'unreachable', cause: 'connect timed out', ms: 3000 };
    };

    it('a target that takes the policy directly gets it NOT through the relay, and the answer says the path and the time', async () => {
      await twoMachines();
      const signed = await browserSigns('laptop', 'echo hello');
      const sent: SignedDocument[] = [];
      const answer = await submitPolicy(a, { policy: signed.policy, document: signed.document }, now(), { direct: delivered(sent) });
      expect(answer).toMatchObject({ ok: true, delivery: 'direct', version: 1, target: { name: 'laptop' }, direct: { outcome: 'installed', ms: 412 } });
      // The sentence of the page is the one of the CLI (same words, success colour).
      expect(answer).toMatchObject({ deliveryText: { tone: 'success', text: 'Delivered directly to laptop (installed, 0.4 s)' } });
      expect(sent).toEqual([signed.document]);
      expect(policyDocs(readMachine(b).uuid)).toHaveLength(0);
      // The record of the policy is kept all the same: the next edit starts from it.
      expect(readPolicyRecord(a, readMachine(b).uuid, adminPublicKey())?.body.version).toBe(1);
    });

    describe('stored request notices of the target (MACH-141)', () => {
      const seedNotices = (target: string) => {
        for (const [n, command] of [[1, 'echo hello'], [2, 'echo other']] as const) {
          const { type: _type, ...rest } = buildRequestNotice({ id: `3f1c2d3e-4a5b-4c6d-8e7f-${String(n).padStart(12, '0')}`, peer: '6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f', peerName: 'agent', shell: SHELL as 'cmd', command, state: 'refused', deadline: null, now: now() });
          recordNotice(a, { ...rest, machine: target, machineName: 'laptop', receivedAt: now() }, now());
        }
      };
      const stored = () => readNotices(a).map((n) => n.command);

      it('taken directly: the notice the signed policy allows is cleared, the other stays', async () => {
        await twoMachines();
        seedNotices(readMachine(b).uuid);
        const signed = await browserSigns('laptop', 'echo hello');
        await submitPolicy(a, { policy: signed.policy, document: signed.document }, now(), { direct: delivered([]) });
        expect(stored()).toEqual(['echo other']);
      });

      it('handed over, stored in the relay inbox or not reached: nothing is cleared', async () => {
        await twoMachines();
        seedNotices(readMachine(b).uuid);
        const handedOver: DirectDelivery = async () => ({ ok: true, outcome: 'installed', handedOver: true, ms: 5 });
        const signed = await browserSigns('laptop', 'echo hello');
        await submitPolicy(a, { policy: signed.policy, document: signed.document }, now(), { direct: handedOver });
        expect(stored()).toEqual(['echo hello', 'echo other']);
        await submitPolicy(a, { policy: signed.policy, document: signed.document }, now(), { direct: unreachable([]) });
        expect(stored()).toEqual(['echo hello', 'echo other']);
      });

      it('a damaged notices file does not fail the delivery: the page text warns and names the file', async () => {
        await twoMachines();
        writeFileSync(noticesFile(a), 'not json');
        const signed = await browserSigns('laptop', 'echo hello');
        const answer = await submitPolicy(a, { policy: signed.policy, document: signed.document }, now(), { direct: delivered([]) });
        expect(answer).toMatchObject({ ok: true, delivery: 'direct', deliveryText: { tone: 'warning', text: expect.stringContaining('Delivered directly to laptop (installed, 0.4 s). Warning: the stored request notices of this machine were not cleaned after the policy (') } });
        expect(readFileSync(noticesFile(a), 'utf8')).toBe('not json');
      });
    });

    it('a target that was already up to date is delivered, and says so', async () => {
      await twoMachines();
      const signed = await browserSigns('laptop', 'echo hello');
      const answer = await submitPolicy(a, { policy: signed.policy, document: signed.document }, now(), { direct: delivered([], 'already-installed') });
      expect(answer).toMatchObject({ ok: true, delivery: 'direct', alreadyThere: true, direct: { outcome: 'already-installed' } });
    });

    it('a target that cannot be reached: the SAME document goes to the inbox and the answer keeps the cause of the fallback', async () => {
      await twoMachines();
      const signed = await browserSigns('laptop', 'echo hello');
      const sent: SignedDocument[] = [];
      const answer = await submitPolicy(a, { policy: signed.policy, document: signed.document }, now(), { direct: unreachable(sent) });
      expect(answer).toMatchObject({ ok: true, delivery: 'inbox', fallback: { code: 'unreachable', cause: 'connect timed out' } });
      expect(answer).toMatchObject({ deliveryText: { tone: 'warning', text: 'laptop is not reachable directly: stored in the relay inbox, it installs it when it comes back (next poll within 60 s, or 5 s while it holds a request). Cause: connect timed out' } });
      expect(policyDocs(readMachine(b).uuid)[0]?.document).toEqual(sent[0]);
    });

    it('with no admin relay token: a target that takes it directly gets it, and nothing goes to a relay', async () => {
      await twoMachines();
      rmSync(join(a, '_secrets_', 'relay-admin.json'));
      const mark = relay.requests.length;
      const signed = await browserSigns('laptop', 'echo hello');
      const sent: SignedDocument[] = [];
      const answer = await submitPolicy(a, { policy: signed.policy, document: signed.document }, now(), { direct: delivered(sent) });
      expect(answer).toMatchObject({ ok: true, delivery: 'direct', version: 1 });
      expect(relay.requests.slice(mark).filter((q) => q.method === 'PUT')).toEqual([]);
    });

    it('with no admin relay token and a target that cannot be reached: OFFLINE (signed and recorded, not delivered), the machine named and the exact command, not an error', async () => {
      await twoMachines();
      rmSync(join(a, '_secrets_', 'relay-admin.json'));
      const mark = relay.requests.length;
      const signed = await browserSigns('laptop', 'echo hello');
      const answer = await submitPolicy(a, { policy: signed.policy, document: signed.document }, now(), { direct: unreachable([]) });
      expect(answer).toMatchObject({ ok: true, delivery: 'offline', version: 1, target: { name: 'laptop' }, fallback: { code: 'unreachable', cause: 'connect timed out' } });
      const text = (answer as { deliveryText: { tone: string; text: string } }).deliveryText;
      expect(text.tone).toBe('warning');
      expect(text.text).toBe(
        `Signed and recorded here (version 1), not delivered yet: laptop cannot be reached (connect timed out). It gets the policy when you press Retry delivery, or run \`machine admin resend --policy ${policyPendingFile(a, readMachine(b).uuid)}\`, while it is online`,
      );
      expect(readPendingPolicy(a, readMachine(b).uuid, adminPublicKey())?.body.version).toBe(1);
      expect(relay.requests.slice(mark).filter((q) => q.method === 'PUT')).toEqual([]);
    });

    it('with no admin relay token, a target that did not answer in time is offline too', async () => {
      await twoMachines();
      rmSync(join(a, '_secrets_', 'relay-admin.json'));
      const signed = await browserSigns('laptop', 'echo hello');
      const silent: DirectDelivery = async () => ({ ok: false, code: 'no-answer', cause: 'no ack in 5 s', ms: 5000 });
      expect(await submitPolicy(a, { policy: signed.policy, document: signed.document }, now(), { direct: silent })).toMatchObject({ ok: true, delivery: 'offline', fallback: { code: 'no-answer' } });
    });

    it('machine requests lists it under SIGNED HERE in the words of the page: Not delivered with the cause, then Installed once the target confirmed (T3)', async () => {
      await twoMachines();
      rmSync(join(a, '_secrets_', 'relay-admin.json'));
      const signed = await browserSigns('laptop', 'echo hello');
      const answer = await submitPolicy(a, { policy: signed.policy, document: signed.document }, now(), { direct: unreachable([]), audit: (entry) => new FileAuditLog(join(a, 'audit.log')).write(entry as never) });
      expect(answer).toMatchObject({ ok: true, delivery: 'offline' });
      const listed = await cli(a, ['requests']);
      expect(listed.code, listed.err).toBe(0);
      expect(listed.out).toContain('SIGNED HERE');
      expect(listed.out).toMatch(/laptop\s+v1\s+Not delivered: connect timed out/);
      acknowledgePending(a);
      const after = await cli(a, ['requests']);
      expect(after.out).toMatch(/laptop\s+v1\s+Installed/);
    });

    describe('a target that ANSWERED and refused the document (T2: the sentence names what it is, the page reads it back)', () => {
      it('refused for another reason than the base: kind delivery-refused, the sentence is the one of the table, the policy stays pending', async () => {
        await twoMachines();
        rmSync(join(a, '_secrets_', 'relay-admin.json'));
        const signed = await browserSigns('laptop', 'echo hello');
        const refused: DirectDelivery = async () => ({ ok: false, code: 'refused', cause: 'laptop refused the document (unverified): altered', ms: 5, refusal: { reason: 'unverified', message: 'cannot verify' } });
        const answer = await submitPolicy(a, { policy: signed.policy, document: signed.document }, now(), { direct: refused });
        expect(answer).toMatchObject({ ok: false, reason: 'delivery-refused', recorded: true });
        const view = parseDeliveryFailure((answer as { message: string }).message);
        expect(view).toMatchObject({ kind: 'refused', machine: 'laptop', version: 1 });
        expect(view?.line).not.toMatch(/See Details/);
        expect(readPendingPolicy(a, readMachine(b).uuid, adminPublicKey())?.body.version).toBe(1);
      });

      it('refused as stale-base: kind stale-base with both versions, and the pending copy is DROPPED (MACH-208, decision Q3): nothing recorded as signed-and-waiting that can never install', async () => {
        await twoMachines();
        rmSync(join(a, '_secrets_', 'relay-admin.json'));
        const signed = await browserSigns('laptop', 'echo hello');
        const text = 'policy refused (stale-base): policy changed, reload: this machine is at version 50, the document was edited from version 0';
        const stale: DirectDelivery = async () => ({ ok: false, code: 'refused', cause: `laptop refused the document (install-refused): ${text}`, ms: 5, refusal: { reason: 'install-refused', message: text } });
        const answer = await submitPolicy(a, { policy: signed.policy, document: signed.document }, now(), { direct: stale });
        expect(answer).toMatchObject({ ok: false, reason: 'stale-base', recorded: true });
        const view = parseDeliveryFailure((answer as { message: string }).message);
        expect(view).toMatchObject({ kind: 'stale-base', machine: 'laptop', version: 1, remoteVersion: 50 });
        expect(view?.action.kind).toBe('allow-again');
        expect(readPendingPolicy(a, readMachine(b).uuid, adminPublicKey())).toBeUndefined();
        expect(readPolicyRecord(a, readMachine(b).uuid, adminPublicKey())).toBeUndefined();
      });

      it('a refusal that is not a stale-base never drops the pending copy of ANOTHER version', async () => {
        await twoMachines();
        rmSync(join(a, '_secrets_', 'relay-admin.json'));
        const first = await browserSigns('laptop', 'echo one');
        const silent: DirectDelivery = async () => ({ ok: false, code: 'no-answer', cause: 'no ack in 5 s', ms: 5000 });
        await submitPolicy(a, { policy: first.policy, document: first.document }, now(), { direct: silent });
        expect(readPendingPolicy(a, readMachine(b).uuid, adminPublicKey())?.body.version).toBe(1);
        const other: DirectDelivery = async () => ({ ok: false, code: 'refused', cause: 'laptop refused the document (unverified): x', ms: 5, refusal: { reason: 'unverified', message: 'x' } });
        await submitPolicy(a, { policy: first.policy, document: first.document }, now(), { direct: other });
        expect(readPendingPolicy(a, readMachine(b).uuid, adminPublicKey())?.body.version).toBe(1);
      });

      it('no route (unknown peer, too old): the sentence is the no-route one with the command that sends the recorded policy', async () => {
        await twoMachines();
        rmSync(join(a, '_secrets_', 'relay-admin.json'));
        const signed = await browserSigns('laptop', 'echo hello');
        const old: DirectDelivery = async () => ({ ok: false, code: 'peer-too-old', cause: 'laptop runs an older build', ms: 5 });
        const answer = await submitPolicy(a, { policy: signed.policy, document: signed.document }, now(), { direct: old });
        expect(answer).toMatchObject({ ok: false, reason: 'relay-error', recorded: true });
        expect(parseDeliveryFailure((answer as { message: string }).message)).toMatchObject({ kind: 'no-route', machine: 'laptop', command: `machine admin resend --policy ${policyPendingFile(a, readMachine(b).uuid)}` });
      });
    });

    describe('an offline policy is retained for Retry delivery (#279)', () => {
      const offlineAnswer = async () => {
        await twoMachines();
        rmSync(join(a, '_secrets_', 'relay-admin.json'));
        const signed = await browserSigns('laptop', 'echo hello');
        const answer = await submitPolicy(a, { policy: signed.policy, document: signed.document }, now(), { direct: unreachable([]) });
        expect(answer).toMatchObject({ ok: true, delivery: 'offline' });
        return signed;
      };

      it('the signed policy is kept as a retained delivery of kind policy, with the exact CLI command as the way out', async () => {
        const signed = await offlineAnswer();
        const kept = retainedDelivery(a, readMachine(b).uuid);
        expect(kept).toMatchObject({ kind: 'policy', subject: { uuid: readMachine(b).uuid, name: 'laptop' }, retry: `machine admin resend --policy ${policyPendingFile(a, readMachine(b).uuid)}` });
        expect(kept?.items).toEqual([{ to: { uuid: readMachine(b).uuid, name: 'laptop' }, kind: 'policy', document: signed.document, policy: signed.policy.body }]);
      });

      it('Retry delivery sends the very same document when the machine is online, then forgets it', async () => {
        const signed = await offlineAnswer();
        const sent: SignedDocument[] = [];
        const retried = await retryDelivery(a, { uuid: readMachine(b).uuid }, now(), { direct: delivered(sent) });
        expect(retried).toMatchObject({ ok: true, failed: false, machines: [{ name: 'laptop', state: 'delivered' }] });
        expect(sent).toEqual([signed.document]);
        expect(retainedDelivery(a, readMachine(b).uuid)).toBeUndefined();
        expect(await retryDelivery(a, { uuid: readMachine(b).uuid }, now(), { direct: delivered([]) })).toMatchObject({ ok: false, reason: 'nothing-retained' });
      });

      it('a second retry that finds the machine still offline says so (stillOffline + "still offline" wording) and keeps the document', async () => {
        await offlineAnswer();
        const retried = await retryDelivery(a, { uuid: readMachine(b).uuid }, now(), { direct: unreachable([]) });
        expect(retried).toMatchObject({ ok: true, stillOffline: [{ uuid: readMachine(b).uuid, name: 'laptop' }], machines: [{ name: 'laptop', state: 'offline' }] });
        const machine = (retried as { machines: Array<{ reason: string; next: string }> }).machines[0];
        expect(machine?.reason).toMatch(/still offline/);
        expect(machine?.next).toMatch(/Retry delivery.*machine admin resend --policy /);
        expect((retried as { text: { out: string } }).text.out).toMatch(/still offline: laptop/);
        expect(retainedDelivery(a, readMachine(b).uuid)?.items).toHaveLength(1);
        // And it still delivers once the machine is back.
        expect(await retryDelivery(a, { uuid: readMachine(b).uuid }, now(), { direct: delivered([]) })).toMatchObject({ ok: true, machines: [{ state: 'delivered' }] });
      });

      describe('stored request notices of the target after a retried delivery (MACH-147)', () => {
        const seed = (target: string) => {
          for (const [n, command] of [[1, 'echo hello'], [2, 'echo other']] as const) {
            const { type: _type, ...rest } = buildRequestNotice({ id: `3f1c2d3e-4a5b-4c6d-8e7f-${String(n).padStart(12, '0')}`, peer: '6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f', peerName: 'agent', shell: SHELL as 'cmd', command, state: 'refused', deadline: null, now: now() });
            recordNotice(a, { ...rest, machine: target, machineName: 'laptop', receivedAt: now() }, now());
          }
        };
        const stored = () => readNotices(a).map((n) => n.command);
        const retry = () => retryDelivery(a, { uuid: readMachine(b).uuid }, now(), { direct: delivered([]) });

        it('the retried policy is acknowledged by the target and is the recorded one: the notice it allows is cleared, the other stays', async () => {
          await offlineAnswer();
          seed(readMachine(b).uuid);
          await retry();
          expect(stored()).toEqual(['echo other']);
        });

        it('still offline, or handed over (installed after a security code): nothing is cleared and the document stays kept', async () => {
          await offlineAnswer();
          seed(readMachine(b).uuid);
          await retryDelivery(a, { uuid: readMachine(b).uuid }, now(), { direct: unreachable([]) });
          expect(stored()).toEqual(['echo hello', 'echo other']);
          const handedOver: DirectDelivery = async () => ({ ok: true, outcome: 'installed', handedOver: true, ms: 5 });
          await retryDelivery(a, { uuid: readMachine(b).uuid }, now(), { direct: handedOver });
          expect(stored()).toEqual(['echo hello', 'echo other']);
        });

        it('a NEWER policy is recorded than the retained one: nothing is cleared and the answer says why', async () => {
          await offlineAnswer();
          seed(readMachine(b).uuid);
          // The retained policy (v1) was acknowledged since: the cache. Another one (v2) was signed here and waits: the latest signed.
          acknowledgePending(a);
          const newer = await browserSigns('laptop', 'echo newer');
          recordPending(a, newer.policy);
          const retried = await retry();
          expect(stored()).toEqual(['echo hello', 'echo other']);
          expect((retried as { text: { out: string } }).text.out).toContain('[warn] the policy version 1 that was delivered is not the latest one signed here (version 2): the stored request notices were left as they are, dismiss them on the Requests page or deliver the latest policy');
        });

        it('a damaged notices file does not fail the retry: the answer warns and names the file', async () => {
          await offlineAnswer();
          writeFileSync(noticesFile(a), 'not json');
          const retried = await retry();
          expect(retried).toMatchObject({ ok: true, failed: false, machines: [{ state: 'delivered' }] });
          expect((retried as { text: { out: string } }).text.out).toContain('[warn] the stored request notices of this machine were not cleaned after the policy (');
          expect(readFileSync(noticesFile(a), 'utf8')).toBe('not json');
        });
      });

      it('a second Allow replaces the retained policy (the newest one is what Retry delivery sends)', async () => {
        await offlineAnswer();
        const second = await browserSigns('laptop', 'echo again');
        await submitPolicy(a, { policy: second.policy, document: second.document }, now(), { direct: unreachable([]) });
        expect(retainedDelivery(a, readMachine(b).uuid)?.items.map((i) => i.document)).toEqual([second.document]);
      });

      it('an Allow of a machine that took it directly does not retain anything', async () => {
        await twoMachines();
        rmSync(join(a, '_secrets_', 'relay-admin.json'));
        const signed = await browserSigns('laptop', 'echo hello');
        await submitPolicy(a, { policy: signed.policy, document: signed.document }, now(), { direct: delivered([]) });
        expect(retainedDelivery(a, readMachine(b).uuid)).toBeUndefined();
      });

      it('a retained approval of the same machine is not lost: the policy is added to it', async () => {
        await twoMachines();
        rmSync(join(a, '_secrets_', 'relay-admin.json'));
        const uuid = readMachine(b).uuid;
        const peerDocument = { body: { id: 'p1', kind: 'peer' } } as unknown as SignedDocument;
        keepForRetry(a, { kind: 'approval', subject: { uuid, name: 'laptop' }, told: [{ uuid, name: 'laptop' }], retry: `machine admin resend ${uuid}`, items: [{ to: { uuid, name: 'laptop' }, kind: 'peer', document: peerDocument }], persistent: [], removal: undefined, machines: [{ uuid, name: 'laptop', state: 'offline', code: 'unreachable', reason: 'x', next: 'y' }] });
        const signed = await browserSigns('laptop', 'echo hello');
        await submitPolicy(a, { policy: signed.policy, document: signed.document }, now(), { direct: unreachable([]) });
        expect(retainedDelivery(a, uuid)?.kind).toBe('approval');
        expect(retainedDelivery(a, uuid)?.items.map((i) => i.kind)).toEqual(['peer', 'policy']);
      });
    });

    it('the list of notice recipients goes directly too, and the answer says which path', async () => {
      await twoMachines();
      const signed = await browserSigns('laptop', 'echo hello');
      const list = await browserSignsList('laptop');
      const sent: SignedDocument[] = [];
      const before = listsOf(b).length;
      const answer = await submitPolicy(a, { policy: signed.policy, document: signed.document, noticeRecipients: list }, now(), { direct: delivered(sent) });
      expect(answer).toMatchObject({ ok: true, delivery: 'direct', noticeRecipients: 'sent', noticeRecipientsPath: 'direct' });
      expect(sent.map((d) => d.body.kind)).toEqual(['policy', 'notice-recipients']);
      expect(listsOf(b)).toHaveLength(before);
      expect(readNoticeSent(a)[readMachine(b).uuid]?.sent).toMatchObject({ serial: list.signed.body.serial, stored: true });
    });
  });

});

describe('the audit line and the log line of a policy signed from the page (MACH-143)', () => {
  const direct = (result: Awaited<ReturnType<DirectDelivery>>): DirectDelivery => async () => result;
  /** The fakes of the daemon: its audit writer and its log. */
  const sinks = () => {
    const audit: Record<string, unknown>[] = [];
    const log: string[] = [];
    return { audit, log, options: { audit: (entry) => void audit.push(entry), log: (line) => void log.push(line) } satisfies SubmitOptions };
  };
  const base = { event: 'admin-policy-signed', via: 'page' };

  it('this machine: ONE audit line (target, versions, counts, lifetime kinds, installed here) and one log line, no command text', async () => {
    await twoMachines();
    const self = readMachine(a).uuid;
    const signed = await browserSigns(self, 'echo mine-secret-looking');
    const s = sinks();
    expect(await submitPolicy(a, { policy: signed.policy }, now(), s.options)).toMatchObject({ ok: true, delivery: 'installed' });
    expect(s.audit).toEqual([{ ...base, ts: expect.any(String), target: self, targetName: 'desktop', version: 1, baseVersion: 0, added: 1, removed: 0, lifetimes: 'permanent 1', delivery: 'installed' }]);
    expect(s.log).toEqual([`Policy v1 signed from the page for desktop: +1 -0 (permanent 1); installed on this machine (${self}, edited from v0)`]);
    expect(JSON.stringify(s.audit) + s.log.join('\n')).not.toMatch(/mine-secret-looking|signature|passphrase/i);
    expect(JSON.stringify(s.audit)).not.toContain(passphrase);
  });

  it('a peer taking it directly is acknowledged; handed over through an introduction is not the same thing', async () => {
    await twoMachines();
    const uuid = readMachine(b).uuid;
    const first = await browserSigns('laptop', 'echo one');
    const s = sinks();
    await submitPolicy(a, { policy: first.policy, document: first.document }, now(), { ...s.options, direct: direct({ ok: true, outcome: 'installed', ms: 10 }) });
    const second = await browserSigns('laptop', 'echo two');
    await submitPolicy(a, { policy: second.policy, document: second.document }, now(), { ...s.options, direct: direct({ ok: true, outcome: 'installed', handedOver: true, ms: 10 }) });
    expect(s.audit.map((l) => [l['version'], l['baseVersion'], l['delivery'], l['target']])).toEqual([[1, 0, 'acknowledged', uuid], [2, 1, 'handed-over', uuid]]);
    expect(s.log[0]).toBe(`Policy v1 signed from the page for laptop: +1 -0 (permanent 1); acknowledged by the target (${uuid}, edited from v0)`);
  });

  it('the relay inbox, with the cause of the failed direct attempt; the removal of an entry counts as removed', async () => {
    await twoMachines();
    const first = await browserSigns('laptop', 'echo one');
    const s = sinks();
    await submitPolicy(a, { policy: first.policy, document: first.document }, now(), s.options);
    acknowledgePending(a);
    const second = await browserSigns('laptop', 'echo one', { edit: 'remove' });
    await submitPolicy(a, { policy: second.policy, document: second.document }, now(), { ...s.options, direct: direct({ ok: false, code: 'unreachable', cause: 'connect timed out', ms: 3000 }) });
    expect(s.audit[0]).toMatchObject({ delivery: 'inbox', added: 1 });
    expect(s.audit[0]).not.toHaveProperty('cause');
    expect(s.audit[1]).toMatchObject({ delivery: 'inbox', added: 0, removed: 1, cause: 'connect timed out' });
    expect(s.audit[1]).not.toHaveProperty('lifetimes');
  });

  it('offline (no relay token, target not dialled): signed and recorded, said as offline with the cause', async () => {
    await twoMachines();
    rmSync(join(a, '_secrets_', 'relay-admin.json'));
    const signed = await browserSigns('laptop', 'echo hello');
    const s = sinks();
    await submitPolicy(a, { policy: signed.policy, document: signed.document }, now(), { ...s.options, direct: direct({ ok: false, code: 'unreachable', cause: 'connect timed out', ms: 3000 }) });
    expect(s.audit).toHaveLength(1);
    expect(s.audit[0]).toMatchObject({ delivery: 'offline', cause: 'connect timed out', version: 1 });
    expect(s.log[0]).toContain('not delivered, the target is offline: connect timed out');
  });

  it('a relay that refuses after the policy was recorded: delivery failed, with the cause (the policy IS signed)', async () => {
    await twoMachines();
    const signed = await browserSigns('laptop', 'echo hello');
    const s = sinks();
    const dead = createRelayClient({ baseUrl: 'http://127.0.0.1:9', token: 'x' });
    expect(await submitPolicy(a, { policy: signed.policy, document: signed.document }, now(), { ...s.options, client: dead })).toMatchObject({ ok: false, recorded: true });
    expect(s.audit).toHaveLength(1);
    expect(s.audit[0]).toMatchObject({ delivery: 'failed', version: 1, added: 1 });
    expect(s.audit[0]?.['cause']).toMatch(/^cannot reach the relay http:\/\/127\.0\.0\.1:9 /);
    expect(JSON.stringify(s.audit)).not.toMatch(/machine admin resend|signed and recorded/);
  });

  it('a policy sent again (the page clicked twice, or Retry) is marked as such, not counted as a new edit', async () => {
    await twoMachines();
    const signed = await browserSigns('laptop', 'echo hello');
    const s = sinks();
    await submitPolicy(a, { policy: signed.policy, document: signed.document }, now(), s.options);
    await submitPolicy(a, { policy: signed.policy, document: signed.document }, now(), s.options);
    expect(s.audit[0]).not.toHaveProperty('retry');
    expect(s.audit[1]).toMatchObject({ retry: true, added: 0, removed: 0, version: 1 });
    expect(s.log[1]).toMatch(/\+0 -0.*\(sent again\)/);
  });

  it('this machine, the very policy already installed: nothing new is signed, so no audit line, one log line says why', async () => {
    await twoMachines();
    const signed = await browserSigns(readMachine(a).uuid, 'echo mine');
    const s = sinks();
    await submitPolicy(a, { policy: signed.policy }, now(), s.options);
    await submitPolicy(a, { policy: signed.policy }, now(), s.options);
    expect(s.audit).toHaveLength(1);
    expect(s.log[1]).toBe(`Policy v1 for desktop is already installed on this machine: nothing to record (${readMachine(a).uuid})`);
  });

  it('a refusal before anything is stored (stale base, bad signature) is a log line with the reason, and no audit line (the page reports its failure itself)', async () => {
    await twoMachines();
    const stale = await browserSigns('laptop', 'echo one');
    const fresh = await browserSigns('laptop', 'echo two');
    const s = sinks();
    await submitPolicy(a, { policy: fresh.policy, document: fresh.document }, now(), s.options);
    acknowledgePending(a);
    const answer = (await submitPolicy(a, { policy: stale.policy, document: stale.document }, now(), s.options)) as { message: string };
    const forged = signPolicy(stale.body, generateSigningKeyPair().privateKeyPkcs8);
    await submitPolicy(a, { policy: forged, document: stale.document }, now(), s.options);
    expect(s.audit).toHaveLength(1);
    expect(s.log[1]).toBe(`Policy v1 for ${readMachine(b).uuid} from the page refused (stale-base): ${answer.message}`);
    expect(s.log[2]).toMatch(new RegExp(`^Policy v1 for ${readMachine(b).uuid} from the page refused \\(bad-signature\\): the policy is not signed by the admin key pinned on this machine`));
  });

  it('a malformed payload is logged without being echoed', async () => {
    await twoMachines();
    const s = sinks();
    await submitPolicy(a, { policy: { body: 'echo hunter2' } }, now(), s.options);
    expect(s.audit).toEqual([]);
    expect(s.log).toHaveLength(1);
    expect(s.log[0]).toMatch(/^A policy from the page was refused \(bad-payload\): /);
    expect(s.log[0]).not.toContain('hunter2');
  });

  it('an audit log that cannot take the line is said in the answer (the policy stays signed and delivered), never silent', async () => {
    await twoMachines();
    const signed = await browserSigns('laptop', 'echo hello');
    const log: string[] = [];
    const answer = await submitPolicy(a, { policy: signed.policy, document: signed.document }, now(), { audit: () => { throw new Error('disk full'); }, log: (l) => void log.push(l) });
    expect(answer).toMatchObject({ ok: true, delivery: 'inbox', auditWarning: 'the policy of "laptop" is signed and delivered (version 1) but the audit log could not take its line: disk full. Fix the audit log of this machine (disk, permissions): this version is not in the history' });
    expect(log.some((l) => l.includes('disk full'))).toBe(true);
  });

  it('a FAILED delivery whose audit line cannot be written carries both: the failure and the audit warning, in the message the page shows (MACH-149)', async () => {
    await twoMachines();
    const signed = await browserSigns('laptop', 'echo hello');
    const refusing = { putInboxDocument: async () => { throw new Error('relay says no'); } } as unknown as RelayClient;
    const answer = await submitPolicy(a, { policy: signed.policy, document: signed.document }, now(), { client: refusing, audit: () => { throw new Error('disk full'); } });
    expect(answer).toMatchObject({ ok: false, reason: 'relay-error', recorded: true, auditWarning: expect.stringContaining('disk full') });
    expect((answer as { message: string }).message).toMatch(/relay says no.*\[warn\].*disk full.*Fix the audit log/s);
  });
});
