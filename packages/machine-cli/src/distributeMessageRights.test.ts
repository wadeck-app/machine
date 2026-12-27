import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newCandidacyRandom, signMessageRights, type MessageRightsBody, type SignedMessageRights } from '@wadeck-app/machine-core';
import { readAdminPin, unlockAdminKey } from './admin.js';
import { PEER_TOO_OLD_KIND_MESSAGE, type DirectAttempt, type DirectDelivery } from './directDelivery.js';
import { adminMachineUuid, adminRelayAccess, distributeMachine, distributeMessageRights, formatDistribution, type Sender } from './distribute.js';
import { createDocumentApplier } from './documentApply.js';
import { startFakeRelay, type FakeRelay } from './fakeRelay.js';
import { readMachine } from './identity.js';
import { installMessageRights, readMessageRights } from './messageRightsStore.js';
import { exportMachineInfo } from './network.js';
import { cli, makeAdmin, ok, type TestAdmin } from './testing.js';

// distributed-mode.md step 6: the signed manifest travels as a `message-rights` document, direct first, then the relay inbox; no manifest, nothing sent.

let root: string;
let adminDir: string;
let relay: FakeRelay;
let admin: TestAdmin;

const pass = async () => admin.passphrase;
const dirOf = (name: string) => join(root, name);
const uuidOf = (name: string) => readMachine(dirOf(name)).uuid;
const nowSeconds = () => Math.floor(Date.now() / 1000);
const puts = (kind: string) => relay.requests.filter((q) => q.method === 'PUT' && /\/inbox\//.test(q.path) && (q.body as { body?: { kind?: string } } | undefined)?.body?.kind === kind);

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-dist-mr-'));
  adminDir = dirOf('desktop');
  for (const name of ['desktop', 'laptop']) {
    mkdirSync(dirOf(name));
    await ok(dirOf(name), ['init', '--name', name]);
  }
  relay = await startFakeRelay();
  admin = makeAdmin(adminDir);
  await ok(adminDir, ['admin', 'login', '87654321', '--full-access', '--relay', relay.url]);
  const info = exportMachineInfo(dirOf('laptop'));
  relay.addCandidacy('cand-laptop', { name: info.name, hostname: 'h', identityPublicKey: info.identityPublicKey, random: newCandidacyRandom(), uuid: info.uuid });
  const approved = await cli(adminDir, ['admin', 'approve', 'cand-laptop', '--relay', relay.url], pass, { ask: async () => 'y' });
  if (approved.code !== 0) {
    throw new Error(approved.err);
  }
  await ok(dirOf('laptop'), ['admin', 'pin', join(adminDir, 'admin.json')]);
});
afterEach(async () => {
  await relay.close();
  rmSync(root, { recursive: true, force: true });
});

async function sender(direct?: DirectDelivery): Promise<Sender> {
  const key = await unlockAdminKey(adminDir, pass);
  const access = adminRelayAccess(adminDir);
  return { client: access.client, adminPrivateKeyPkcs8: key.privateKeyPkcs8, adminUuid: adminMachineUuid(adminDir), now: nowSeconds, configDir: adminDir, ...(direct ? { direct } : {}) };
}

async function manifest(serial = nowSeconds(), over: Partial<MessageRightsBody> = {}): Promise<SignedMessageRights> {
  const key = await unlockAdminKey(adminDir, pass);
  return signMessageRights({ v: 1, adminKeyId: admin.adminKeyId, serial, issuedAt: nowSeconds(), rights: [{ receiver: uuidOf('laptop'), origin: uuidOf('desktop'), topics: ['task'] }], ...over }, key.privateKeyPkcs8);
}

/** The laptop as a peer in this process: a direct delivery IS the applier of the laptop (the same function the daemon calls). */
function laptopPeer(): DirectDelivery {
  const apply = createDocumentApplier({ configDir: dirOf('laptop'), self: readMachine(dirOf('laptop')), now: nowSeconds });
  return async (_to, document) => {
    const r = apply(document);
    if (r.status === 'installed' || r.status === 'already-installed') {
      return { ok: true, outcome: r.status, ms: 5 };
    }
    return { ok: false, code: 'refused', cause: `laptop refused the document (${r.status})`, ms: 5 };
  };
}
const held = () => readMessageRights(dirOf('laptop'), readAdminPin(dirOf('laptop')).adminPublicKey);
const failing = (attempt: Omit<Extract<DirectAttempt, { ok: false }>, 'ok' | 'ms'>): DirectDelivery => async () => ({ ok: false, ms: 3, ...attempt });

describe('distributeMessageRights', () => {
  it('ROUND TRIP: taken directly by the peer, the peer holds the very manifest, nothing goes to the relay', async () => {
    const signed = await manifest();
    const report = await distributeMessageRights(adminDir, signed, await sender(laptopPeer()));
    expect(report.failures).toEqual([]);
    expect(report.direct).toMatchObject([{ toName: 'laptop', kind: 'message-rights', outcome: 'installed' }]);
    expect(puts('message-rights')).toHaveLength(0);
    expect(held()).toEqual(signed);
  });

  it('a peer that cannot be reached gets the SAME sealed document through the relay inbox, and applies it from there', async () => {
    const signed = await manifest();
    const report = await distributeMessageRights(adminDir, signed, await sender(failing({ code: 'unreachable', cause: 'connect timed out' })));
    expect(report.delivered).toBe(1);
    expect(report.fallbacks).toMatchObject([{ toName: 'laptop', kind: 'message-rights', code: 'unreachable' }]);
    expect(puts('message-rights')).toHaveLength(1);
    const apply = createDocumentApplier({ configDir: dirOf('laptop'), self: readMachine(dirOf('laptop')), now: nowSeconds });
    const inbox = relay.inbox(uuidOf('laptop')).filter((d) => (d.document as { body: { kind: string } }).body.kind === 'message-rights');
    expect(inbox).toHaveLength(1);
    expect(apply(inbox[0]?.document)).toMatchObject({ status: 'installed', kind: 'message-rights' });
    expect(held()).toEqual(signed);
    const text = formatDistribution(report, 'the message rights', 'machine admin resend <machine>');
    expect(text.out).toContain('waiting: not reachable, the relay holds it until it returns');
  });

  it('sending the same manifest again is idempotent: the relay already has it', async () => {
    const signed = await manifest();
    const down = failing({ code: 'unreachable', cause: 'down' });
    await distributeMessageRights(adminDir, signed, await sender(down));
    const again = await distributeMessageRights(adminDir, signed, await sender(down));
    expect(again.alreadyThere).toBe(1);
    expect(again.failures).toEqual([]);
  });

  it('a peer on an older build that does not know the kind is reported with the fix, and the document stays in the relay inbox', async () => {
    const signed = await manifest();
    const old = failing({ code: 'peer-too-old', cause: PEER_TOO_OLD_KIND_MESSAGE('laptop', 'message-rights') });
    const report = await distributeMessageRights(adminDir, signed, await sender(old));
    expect(report.fallbacks?.[0]).toMatchObject({ code: 'peer-too-old' });
    expect(report.fallbacks?.[0]?.cause).toMatch(/does not know the document kind message-rights.*machine cli update/);
    expect(puts('message-rights')).toHaveLength(1);
    expect(formatDistribution(report, 'the message rights', 'retry').out).toMatch(/machine cli update/);
  });

  it('a manifest too large for one document is a failure line per machine naming the fix, nothing is sent', async () => {
    const topics = Array.from({ length: 16 }, (_, i) => `topic-${String(i).padStart(2, '0')}-${'x'.repeat(50)}`);
    const rights = Array.from({ length: 256 }, (_, i) => ({ receiver: uuidOf('laptop'), origin: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, topics }));
    const report = await distributeMessageRights(adminDir, await manifest(nowSeconds(), { rights }), await sender(laptopPeer()));
    expect(report.failures).toHaveLength(1);
    expect(report.failures[0]).toMatchObject({ toName: 'laptop', kind: 'message-rights' });
    expect(report.failures[0]?.message).toMatch(/256 entries.*machine admin message-rights remove/s);
    expect(held()).toBeUndefined();
    const text = formatDistribution(report, 'the message rights', 'machine admin resend <machine>');
    expect(text.failed).toBe(true);
    expect(text.err).toContain('Fix:');
  });

  it('the stored manifest follows an approval or `machine admin resend <machine>`: sent to the subject, nothing when none is stored', async () => {
    const withNone = await distributeMachine(adminDir, uuidOf('laptop'), await sender(laptopPeer()));
    expect(withNone.direct?.some((d) => d.kind === 'message-rights') ?? false).toBe(false);
    const signed = await manifest();
    installMessageRights(adminDir, signed, admin.adminPublicKey);
    const report = await distributeMachine(adminDir, uuidOf('laptop'), await sender(laptopPeer()));
    expect(report.failures).toEqual([]);
    expect(report.direct?.some((d) => d.kind === 'message-rights' && d.toName === 'laptop')).toBe(true);
    expect(held()).toEqual(signed);
    // A rename does not resend it (the machine already holds it).
    const rename = await distributeMachine(adminDir, uuidOf('laptop'), await sender(laptopPeer()), { aliases: false });
    expect(rename.direct?.some((d) => d.kind === 'message-rights') ?? false).toBe(false);
  });
});
