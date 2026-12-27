import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newCandidacyRandom, openPairSecret, signRegistration, verifyInboxDocument, type SignedDocument, type SignedRegistration } from '@wadeck-app/machine-core';
import { buildRenameSelf, type BuiltRename } from '@wadeck-app/machine-webcrypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { unlockAdminKey } from './admin.js';
import { makeCommands } from './commands.js';
import { createDocumentApplier } from './documentApply.js';
import { retainedDelivery, retryDelivery } from './deliveryRetry.js';
import { startFakeRelay, type FakeRelay } from './fakeRelay.js';
import { identityFile, readMachine, readNameSerial, readSelfRegistration } from './identity.js';
import { exportMachineInfo, importPeer, loadNetwork } from './network.js';
import { createRelayClient, RelayError, type RelayClient } from './relayClient.js';
import { relayAdminFile } from './relayStore.js';
import { renameApply, renameContext, type RenameApplyAnswer, type RenameContextOk } from './renameFromPage.js';
import { cli, makeAdmin, ok, type TestAdmin } from './testing.js';

// Rename of THE ADMIN MACHINE from the page (decision 120). The browser signs the one registration and a `peer` document per peer (the pair secret of each pair sealed
// by the daemon, unchanged); the daemon verifies against the pinned key, re-plans, applies the name to its own identity file and delivers. Here the page is the real
// machine-webcrypto builder.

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
  root = mkdtempSync(join(tmpdir(), 'machine-renameselfpage-'));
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
const inboxOf = (name: string) => relay.inbox(uuidOf(name)).map((d) => d.document as SignedDocument);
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
const contextOfSelf = (dir = adminDir): RenameContextOk => {
  const context = renameContext(dir, { uuid: readMachine(dir).uuid }, nowSeconds());
  if (!context.ok) {
    throw new Error(`test: ${context.message}`);
  }
  return context;
};
const applied = (answer: RenameApplyAnswer) => {
  if (!answer.ok) {
    throw new Error(`${answer.reason}: ${answer.message}`);
  }
  return answer;
};
const secretOf = (name: string) => loadNetwork(adminDir, nowSeconds()).directory.find(uuidOf(name))?.pairSecret.toString('base64url');

interface PageRun {
  context: RenameContextOk;
  built: BuiltRename;
  payload: Record<string, unknown>;
}

/** What the page does after one passphrase, with the real builder. `mutate` tampers with the built result before it is posted. */
async function pageRenamesSelf(newName: string, mutate: (built: BuiltRename) => Promise<BuiltRename> | BuiltRename = (b) => b): Promise<PageRun> {
  const context = contextOfSelf();
  if (context.self === null) {
    throw new Error('test: the context of the admin machine has no `self`');
  }
  const pair = await unlockAdminKey(adminDir, pass);
  const key = await crypto.subtle.importKey('pkcs8', pair.privateKeyPkcs8 as BufferSource, 'Ed25519', false, ['sign']);
  const built = await mutate(
    await buildRenameSelf({
      adminPrivateKey: key,
      adminPublicKey: pair.publicKey,
      adminKeyId: context.adminKeyId,
      self: { uuid: context.machine.uuid, name: context.machine.name, identityPublicKey: context.self.identityPublicKey },
      heldSerial: context.self.heldSerial,
      newName,
      machines: context.machines,
      networkAliases: context.networkAliases,
      revokedUpTo: context.revokedUpTo ?? undefined,
      others: context.others,
      sealedPairSecrets: context.self.sealedPairSecrets,
      now: nowSeconds(),
    }),
  );
  return { context, built, payload: { uuid: context.machine.uuid, signed: built.signed, documents: built.documents, noticeRecipients: built.noticeRecipients } };
}

const unchanged = () => {
  expect(readMachine(adminDir).name).toBe('desktop');
  expect(readNameSerial(adminDir)).toBe(0);
  expect(newPuts()).toHaveLength(0);
};

describe('renameContext of THE ADMIN MACHINE', () => {
  it('has no registration of its own to show; carries its identity key, the serial held, every peer and the pair secret of each pair sealed to that peer', () => {
    const context = contextOfSelf();
    expect(context.machine).toMatchObject({ uuid: uuidOf('desktop'), name: 'desktop', serial: 0 });
    expect(context.current).toBeNull();
    expect(context.self?.identityPublicKey).toBe(exportMachineInfo(adminDir).identityPublicKey);
    expect(context.self?.heldSerial).toBe(0);
    expect(context.others.map((r: SignedRegistration) => r.body.name).sort()).toEqual(['laptop', 'server']);
    expect(context.machines.map((m) => m.name).sort()).toEqual(['desktop', 'laptop', 'server']);
    expect(context.noticeRecipients).toBeNull();
    expect(Object.keys(context.self?.sealedPairSecrets ?? {}).sort()).toEqual([uuidOf('laptop'), uuidOf('server')].sort());
  });

  it('the answer carries no pair secret in the clear', () => {
    const text = JSON.stringify(contextOfSelf());
    expect(text).not.toContain(secretOf('laptop') as string);
    expect(text).not.toContain(secretOf('server') as string);
  });

  it('is served by the daemon command of the same name', () => {
    expect(makeCommands(adminDir, 'test', nowSeconds).renameContext({ uuid: uuidOf('desktop') })).toMatchObject({ ok: true, machine: { name: 'desktop' }, current: null });
  });
});

describe('renameApply of THE ADMIN MACHINE: verify what the page signed, apply it here, tell the peers', () => {
  it('L4: a peer whose trust was revoked is named in the result lines as not told', async () => {
    expect((await cli(adminDir, ['admin', 'revoke', 'server'], pass, { ask: yes })).code).toBe(0);
    baseline = inboxPuts().length;
    const run = await pageRenamesSelf('main');
    const answer = applied(await renameApply(adminDir, run.payload, nowSeconds()));
    expect(answer.text.out + answer.text.err).toMatch(/not told: server [(]revoked[)]/);
  });

  it('applies the name to the identity file (name, serial, the registration), keeps every pair secret, delivers ONE peer document per peer and nothing else; calls the hook so the daemon takes the name', async () => {
    const run = await pageRenamesSelf('main');
    const before = { laptop: secretOf('laptop'), server: secretOf('server') };
    const renamed: string[] = [];
    const answer = applied(await renameApply(adminDir, run.payload, nowSeconds(), { onSelfRenamed: (name) => renamed.push(name) }));
    expect(answer.failed).toBe(false);
    expect(answer.report.failures).toEqual([]);
    expect(renamed).toEqual(['main']);
    expect(readMachine(adminDir).name).toBe('main');
    expect(readNameSerial(adminDir)).toBe(run.built.signed.body.serial);
    expect(readSelfRegistration(adminDir)).toEqual(run.built.signed);
    expect(JSON.parse(readFileSync(identityFile(adminDir), 'utf8')).privateKey).toBeTypeOf('string');
    expect(secretOf('laptop')).toBe(before.laptop);
    expect(secretOf('server')).toBe(before.server);
    expect(answer.subject).toEqual({ uuid: uuidOf('desktop'), name: 'main' });
    expect(answer.retry).toBe('machine admin rename main main');
    expect(answer.machines.map((m) => [m.name, m.state]).sort()).toEqual([
      ['laptop', 'inbox'],
      ['server', 'inbox'],
    ]);
    const kinds = (name: string) => newPuts().filter((q) => q.path.includes(uuidOf(name))).map((q) => (q.body as { body: { kind: string } }).body.kind);
    expect(kinds('laptop')).toEqual(['peer']);
    expect(kinds('server')).toEqual(['peer']);
    expect(newPuts().some((q) => q.path.includes(uuidOf('desktop')))).toBe(false);
    for (const put of newPuts()) expect(put.authorization).toBe(`Bearer ${relay.adminToken}`);
    expect(JSON.stringify(answer)).not.toContain(relay.adminToken);
    expect(JSON.stringify(answer)).not.toContain(before.laptop as string);
  });

  it('what a peer holding the older registration of this machine does with the document: replaces it, same pair secret', async () => {
    await ok(dirOf('laptop'), ['admin', 'pin', join(adminDir, 'admin.json')]);
    const key = await unlockAdminKey(adminDir, pass);
    const issuedAt = nowSeconds() - 86_400 * 30;
    const oldRegistration = signRegistration(
      { v: 1, uuid: uuidOf('desktop'), name: 'desktop', identityPublicKey: readMachine(adminDir).identity.publicKey, serial: issuedAt, validFrom: issuedAt, validTo: issuedAt + 365 * 86_400, adminKeyId: contextOfSelf().adminKeyId },
      key.privateKeyPkcs8,
    );
    importPeer(dirOf('laptop'), { registration: oldRegistration, pairSecret: secretOf('laptop') as string }, { now: nowSeconds() });
    const run = await pageRenamesSelf('main');
    applied(await renameApply(adminDir, run.payload, nowSeconds()));
    const apply = createDocumentApplier({ configDir: dirOf('laptop'), self: readMachine(dirOf('laptop')), now: nowSeconds });
    for (const document of inboxOf('laptop')) expect(['installed', 'already-installed'], JSON.stringify(document.body)).toContain(apply(document).status);
    const view = loadNetwork(dirOf('laptop'), nowSeconds()).directory.find(uuidOf('desktop'));
    expect(view?.name).toBe('main');
    expect(view?.pairSecret.toString('base64url')).toBe(secretOf('laptop'));
    const verified = verifyInboxDocument(inboxOf('laptop').at(-1), { adminPublicKey: admin.adminPublicKey, selfUuid: uuidOf('laptop'), now: nowSeconds(), identityPrivateKeyPkcs8: readMachine(dirOf('laptop')).identity.privateKeyPkcs8 });
    if (!verified.ok || verified.kind !== 'peer') {
      throw new Error('peer document expected');
    }
    expect(openPairSecret(verified, readMachine(dirOf('laptop')).identity.privateKeyPkcs8)).toBe(secretOf('laptop'));
  });

  it('is served by the daemon command of the same name, which tells the daemon the new name through its hook', async () => {
    const run = await pageRenamesSelf('main');
    const names: string[] = [];
    expect(await makeCommands(adminDir, 'test', nowSeconds, undefined, undefined, { onSelfRenamed: (name) => names.push(name) }).renameApply(run.payload)).toMatchObject({ ok: true, failed: false });
    expect(names).toEqual(['main']);
  });

  it('the hook is not called when nothing was applied', async () => {
    const run = await pageRenamesSelf('main');
    const names: string[] = [];
    await makeCommands(adminDir, 'test', nowSeconds, undefined, undefined, { onSelfRenamed: (name) => names.push(name) }).renameApply({ ...run.payload, extra: 1 });
    expect(names).toEqual([]);
  });

  it('a relay that refuses one peer: the rename stands, the peer is named with the retry command, and the page retries WITHOUT a passphrase', async () => {
    const run = await pageRenamesSelf('main');
    const first = applied(await renameApply(adminDir, run.payload, nowSeconds(), { client: refusing([uuidOf('server')]) }));
    expect(first.failed).toBe(true);
    expect(readMachine(adminDir).name).toBe('main');
    expect(first.text.err).toContain('machine admin rename main main');
    expect(first.machines.find((m) => m.name === 'server')).toMatchObject({ state: 'failed', code: 'not-stored' });
    expect(retainedDelivery(adminDir, uuidOf('desktop'))?.kind).toBe('rename');
    const before = inboxPuts().length;
    const second = await retryDelivery(adminDir, { uuid: uuidOf('desktop') }, nowSeconds());
    if (!second.ok) {
      throw new Error(second.message);
    }
    expect(second.failed).toBe(false);
    expect(inboxPuts().slice(before).every((p) => p.path.includes(uuidOf('server')))).toBe(true);
    expect(retainedDelivery(adminDir, uuidOf('desktop'))).toBeUndefined();
  });

  it('with no admin relay token the rename is applied HERE, the peers that cannot be dialled are named offline with the retry (not a failure), and their documents are kept', async () => {
    const run = await pageRenamesSelf('main');
    unlinkSync(relayAdminFile(adminDir));
    const down = async () => ({ ok: false as const, code: 'unreachable' as const, cause: 'connect ECONNREFUSED', ms: 1 });
    const answer = applied(await renameApply(adminDir, run.payload, nowSeconds(), { direct: down }));
    expect(answer.failed).toBe(false);
    expect(answer.text.out).toMatch(/not told yet/);
    expect(answer.text.out).toContain('machine admin rename main main');
    expect(readMachine(adminDir).name).toBe('main');
    expect(newPuts()).toHaveLength(0);
    expect(retainedDelivery(adminDir, uuidOf('desktop'))?.items.length).toBe(2);
  });

  it('a document the page did not send is a failure naming the peer; the rename stands', async () => {
    const run = await pageRenamesSelf('main', (b) => ({ ...b, documents: b.documents.filter((d) => d.body.to !== uuidOf('server')) }));
    const answer = applied(await renameApply(adminDir, run.payload, nowSeconds()));
    expect(answer.failed).toBe(true);
    expect(answer.machines.find((m) => m.name === 'server')).toMatchObject({ state: 'failed' });
    expect(readMachine(adminDir).name).toBe('main');
  });
});

describe('renameApply of THE ADMIN MACHINE refuses, nothing applied or delivered', () => {
  it('another shape of payload, a notice list (this rename sends none), a machine without the admin key', async () => {
    const run = await pageRenamesSelf('main');
    expect(failure(await renameApply(adminDir, { ...run.payload, extra: 1 }, nowSeconds())).reason).toBe('bad-payload');
    expect(failure(await renameApply(adminDir, { ...run.payload, noticeRecipients: { body: {}, signature: 'x' } }, nowSeconds())).reason).toBe('bad-payload');
    expect(failure(await renameApply(dirOf('laptop'), run.payload, nowSeconds())).reason).toBe('no-admin-key');
    unchanged();
  });

  it('a registration signed by another admin key', async () => {
    const run = await pageRenamesSelf('main');
    mkdirSync(dirOf('other'));
    await ok(dirOf('other'), ['init', '--name', 'other']);
    const other = makeAdmin(dirOf('other'));
    const otherKey = await unlockAdminKey(dirOf('other'), async () => other.passphrase);
    const answer = failure(await renameApply(adminDir, { ...run.payload, signed: signRegistration(run.built.signed.body, otherKey.privateKeyPkcs8) }, nowSeconds()));
    expect(answer.reason).toBe('bad-registration');
    expect(answer.message).toMatch(/Nothing was installed/);
    unchanged();
  });

  it.each([
    ['a serial that is not the planned one', (b: SignedRegistration['body']) => ({ ...b, serial: b.serial + 4 })],
    ['another identity key', (b: SignedRegistration['body']) => ({ ...b, identityPublicKey: 'A'.repeat(43) })],
    ['a longer validity than 365 days', (b: SignedRegistration['body']) => ({ ...b, validTo: b.validTo + 86_400 })],
    ['another machine', (b: SignedRegistration['body']) => ({ ...b, uuid: STRANGER })],
  ])('a signed registration that is not exactly the planned rename (%s)', async (_label, mutate) => {
    const run = await pageRenamesSelf('main');
    const pair = await unlockAdminKey(adminDir, pass);
    const tampered = signRegistration(mutate(run.built.signed.body), pair.privateKeyPkcs8);
    const answer = failure(await renameApply(adminDir, { ...run.payload, signed: tampered }, nowSeconds()));
    expect(['bad-registration', 'bad-payload', 'not-trusted']).toContain(answer.reason);
    expect(answer.message).toMatch(/Nothing was installed/);
    unchanged();
  });

  it('the same rename posted twice (a replay): the second one does not exceed the serial held and is refused, nothing is sent again', async () => {
    const run = await pageRenamesSelf('main');
    applied(await renameApply(adminDir, run.payload, nowSeconds()));
    const puts = inboxPuts().length;
    const again = failure(await renameApply(adminDir, run.payload, nowSeconds()));
    expect(again.reason).toBe('bad-registration');
    expect(again.message).toMatch(/not-newer|not above the held serial/);
    expect(inboxPuts()).toHaveLength(puts);
  });

  it('a registration dated long ago (a stale or replayed one)', async () => {
    const pair = await unlockAdminKey(adminDir, pass);
    const run = await pageRenamesSelf('main');
    const old = nowSeconds() - 3_600;
    const stale = signRegistration({ ...run.built.signed.body, validFrom: old, serial: old, validTo: old + 365 * 86_400 }, pair.privateKeyPkcs8);
    expect(failure(await renameApply(adminDir, { ...run.payload, signed: stale }, nowSeconds())).message).toMatch(/Nothing was installed/);
    unchanged();
  });

  it('re-plans the rename HERE: a name used by another machine, a lookalike, the same name', async () => {
    const pair = await unlockAdminKey(adminDir, pass);
    const run = await pageRenamesSelf('main');
    for (const [name, message] of [
      ['laptop', /already used by machine "laptop"/],
      ['lap-top', /only by hyphens/],
      ['desktop', /nothing to change|already has the name/],
    ] as const) {
      const signed = signRegistration({ ...run.built.signed.body, name }, pair.privateKeyPkcs8);
      expect(failure(await renameApply(adminDir, { ...run.payload, signed }, nowSeconds())).message, name).toMatch(message);
    }
    unchanged();
  });

  it('a document with another id, for a stranger, of another kind, or duplicated', async () => {
    const run = await pageRenamesSelf('main');
    const original = run.built.documents[0] as SignedDocument;
    expect(failure(await renameApply(adminDir, { ...run.payload, documents: [{ ...original, body: { ...original.body, id: 'AAAAAAAAAAAAAAAAAAAAAA' } }] }, nowSeconds())).reason).toBe('bad-document');
    expect(failure(await renameApply(adminDir, { ...run.payload, documents: [{ ...original, body: { ...original.body, to: STRANGER } }] }, nowSeconds())).reason).toBe('bad-document');
    expect(failure(await renameApply(adminDir, { ...run.payload, documents: [original, original] }, nowSeconds())).reason).toBe('bad-document');
    expect(failure(await renameApply(adminDir, { ...run.payload, documents: [{ ...original, body: { ...original.body, kind: 'revocation' } }] }, nowSeconds())).reason).toBe('bad-document');
    unchanged();
  });

  it('a revoked peer between the context and the apply is refused by the document check (the page and this machine disagree)', async () => {
    const run = await pageRenamesSelf('main');
    await cli(adminDir, ['admin', 'revoke', 'laptop'], pass, { ask: yes });
    baseline = inboxPuts().length;
    expect(failure(await renameApply(adminDir, run.payload, nowSeconds())).reason).toBe('bad-document');
    expect(readMachine(adminDir).name).toBe('desktop');
    expect(newPuts()).toHaveLength(0);
  });
});
