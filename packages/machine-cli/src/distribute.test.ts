import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { derivePairSecretV2, documentId, generateSigningKeyPair, newCandidacyRandom, openPairSecret, verifyInboxDocument, type SignedRegistration } from '@wadeck-app/machine-core';
import { unlockAdminKey } from './admin.js';
import { startFakeRelay, type FakeRelay } from './fakeRelay.js';
import { readMachine } from './identity.js';
import { exportMachineInfo, loadNetwork } from './network.js';
import { cli, makeAdmin, ok, type TestAdmin } from './testing.js';

let root: string;
let adminDir: string;
let relay: FakeRelay;
let admin: TestAdmin;

const yes = async () => 'y';
const pass = async () => admin.passphrase;
const dirOf = (name: string) => join(root, name);
const uuidOf = (name: string) => readMachine(dirOf(name)).uuid;
const nowSeconds = () => Math.floor(Date.now() / 1000);
const approveArgs = (id: string) => ['admin', 'approve', id, '--relay', relay.url];

/** The relay lists a candidacy the machine in `name` would have posted (the admin side does not need the join itself). */
async function enroll(name: string, options: { ask?: (l: string) => Promise<string>; again?: number; identityPublicKey?: string } = {}) {
  const info = exportMachineInfo(dirOf(name));
  // A renewal is a second candidacy of the same machine, a few seconds later (the serial of a registration is its date in seconds).
  const id = `cand-${name}${options.again !== undefined ? `-${options.again}` : ''}`;
  relay.addCandidacy(id, { name: info.name, hostname: 'h', identityPublicKey: options.identityPublicKey ?? info.identityPublicKey, random: newCandidacyRandom(), uuid: info.uuid });
  const again = options.again;
  const clock = again !== undefined ? { now: () => new Date((nowSeconds() + again * 2) * 1000) } : {};
  return { id, result: await cli(adminDir, approveArgs(id), pass, { ask: options.ask ?? yes, ...clock }) };
}

/** The documents of an inbox without the list of notice recipients, which rides every distribution (request-notices.md, tested in noticeRecipientsDistribute.test.ts). */
const inboxOf = (name: string) => relay.inbox(uuidOf(name)).filter((d) => (d.document as { body: { kind: string } }).body.kind !== 'notice-recipients');
const verified = (name: string, document: unknown) =>
  verifyInboxDocument(document, { adminPublicKey: admin.adminPublicKey, selfUuid: uuidOf(name), now: nowSeconds(), identityPrivateKeyPkcs8: readMachine(dirOf(name)).identity.privateKeyPkcs8 });
const inboxPuts = () => relay.requests.filter((q) => q.method === 'PUT' && /\/inbox\//.test(q.path) && (q.body as { body?: { kind?: string } } | undefined)?.body?.kind !== 'notice-recipients');

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-distribute-'));
  adminDir = dirOf('desktop');
  for (const name of ['desktop', 'laptop', 'server']) {
    mkdirSync(dirOf(name));
    await ok(dirOf(name), ['init', '--name', name]);
  }
  relay = await startFakeRelay();
  admin = makeAdmin(adminDir);
  await ok(adminDir, ['admin', 'login', '87654321', '--full-access', '--relay', relay.url]);
});
afterEach(async () => {
  await relay.close();
  rmSync(root, { recursive: true, force: true });
});

describe('machine admin approve distributes the new machine to the existing peers', () => {
  it('the first machine of a network has nobody to tell: no document, and the output says so', async () => {
    const { result } = await enroll('laptop');
    expect(result.code, result.err).toBe(0);
    expect(inboxPuts()).toHaveLength(0);
    expect(result.out).toMatch(/no other peer/i);
  });

  it('the second machine: one peer document to each side, sealed to the right key, with the same pair secret, after the decision', async () => {
    await enroll('laptop');
    const { id, result } = await enroll('server');
    expect(result.code, result.err).toBe(0);

    const toLaptop = inboxOf('laptop');
    const toServer = inboxOf('server');
    expect(toLaptop).toHaveLength(1);
    expect(toServer).toHaveLength(1);
    // Never to the admin machine itself, never a third copy.
    expect(inboxOf('desktop')).toHaveLength(0);

    const aboutServer = verified('laptop', toLaptop[0]?.document);
    const aboutLaptop = verified('server', toServer[0]?.document);
    if (!aboutServer.ok || aboutServer.kind !== 'peer' || !aboutLaptop.ok || aboutLaptop.kind !== 'peer') throw new Error('expected two verified peer documents');
    expect(aboutServer.registration.uuid).toBe(uuidOf('server'));
    expect(aboutServer.registration.identityPublicKey).toBe(exportMachineInfo(dirOf('server')).identityPublicKey);
    expect(aboutLaptop.registration.uuid).toBe(uuidOf('laptop'));
    expect(aboutServer.adminUuid).toBe(uuidOf('desktop'));
    // Each side opens its own sealed secret with its own identity key, and both get the same secret.
    const secretOfLaptop = openPairSecret(aboutServer, readMachine(dirOf('laptop')).identity.privateKeyPkcs8);
    const secretOfServer = openPairSecret(aboutLaptop, readMachine(dirOf('server')).identity.privateKeyPkcs8);
    expect(secretOfLaptop).toBe(secretOfServer);
    expect(Buffer.from(secretOfLaptop, 'base64url')).toHaveLength(32);
    // The secret is NOT the pair secret the admin shares with either machine.
    const adminNetwork = loadNetwork(adminDir, nowSeconds());
    expect(adminNetwork.directory.find(uuidOf('laptop'))?.pairSecret.toString('base64url')).not.toBe(secretOfLaptop);

    // After the decision, never before; and with the admin token only.
    const decisionIndex = relay.requests.findIndex((q) => q.method === 'PUT' && q.path === `/api/machines/candidacies/${id}/decision`);
    const firstPut = relay.requests.findIndex((q) => q.method === 'PUT' && q.path.includes('/inbox/') && (q.body as { body?: { kind?: string } }).body?.kind === 'peer');
    expect(firstPut).toBeGreaterThan(decisionIndex);
    for (const put of inboxPuts()) expect(put.authorization).toBe(`Bearer ${relay.adminToken}`);
    expect(result.out).toMatch(/1 machine/);
    // Neither the secret nor a token reaches the output.
    expect(result.out + result.err).not.toContain(secretOfLaptop);
    expect(result.out + result.err).not.toContain(relay.adminToken);
  });

  it('the delivered pair secret is exactly derivePairSecretV2 of the admin key and both registrations (unlocked in the test)', async () => {
    await enroll('laptop');
    await enroll('server');
    const aboutServer = verified('laptop', inboxOf('laptop')[0]?.document);
    const aboutLaptop = verified('server', inboxOf('server')[0]?.document);
    if (!aboutServer.ok || aboutServer.kind !== 'peer' || !aboutLaptop.ok || aboutLaptop.kind !== 'peer') throw new Error('expected two verified peer documents');
    const key = await unlockAdminKey(adminDir, pass);
    const expected = derivePairSecretV2(
      key.privateKeyPkcs8,
      { uuid: aboutServer.registration.uuid, serial: aboutServer.registration.serial },
      { uuid: aboutLaptop.registration.uuid, serial: aboutLaptop.registration.serial },
    );
    expect(openPairSecret(aboutServer, readMachine(dirOf('laptop')).identity.privateKeyPkcs8)).toBe(expected);
    expect(openPairSecret(aboutLaptop, readMachine(dirOf('server')).identity.privateKeyPkcs8)).toBe(expected);
  });

  it('ids, issuedAt and expiry are stable: they come from the registrations, not from the clock', async () => {
    await enroll('laptop');
    await enroll('server');
    const doc = inboxOf('laptop')[0]?.document as { body: { id: string; issuedAt: number; expiresAt: number } };
    const registration = (verified('laptop', doc) as unknown as { registration: SignedRegistration['body'] }).registration;
    expect(doc.body.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(doc.body.issuedAt).toBe(registration.validFrom);
    expect(doc.body.expiresAt).toBeGreaterThan(doc.body.issuedAt);
    expect(doc.body.expiresAt - doc.body.issuedAt).toBeLessThanOrEqual(30 * 86_400);
  });

  it('nothing is sent when the decision itself fails (the approval did not happen)', async () => {
    await enroll('laptop');
    relay.addCandidacy('cand-server', { name: 'server', hostname: 'h', identityPublicKey: exportMachineInfo(dirOf('server')).identityPublicKey, random: newCandidacyRandom(), uuid: uuidOf('server') });
    relay.force('/api/machines/candidacies/cand-server/decision', 500, { success: false, error: 'store_unavailable', message: 'down' }, {}, 'PUT');
    const r = await cli(adminDir, approveArgs('cand-server'), pass, { ask: yes });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/NOT approved/);
    expect(inboxPuts()).toHaveLength(0);
  });

  it('a failed delivery is loud, names the machine and the exact retry command, and does NOT undo the approval', async () => {
    await enroll('laptop');
    relay.force(`/api/machines/${uuidOf('laptop')}/inbox`, 500, { success: false, error: 'store_unavailable', message: 'disk full' }, {}, 'PUT');
    const { id, result } = await enroll('server');
    expect(result.code).toBe(1);
    expect(result.err).toContain('laptop');
    expect(result.err).toContain(uuidOf('laptop'));
    expect(result.err).toMatch(/disk full|failed \(500\)/);
    expect(result.err).toContain(`machine admin distribute ${uuidOf('server')}`);
    expect(result.err).toMatch(/approval (stands|is kept|was not undone)/i);
    // The approval stands and the final code was printed.
    expect(relay.candidacies.get(id)?.status).toBe('approved');
    expect(result.out).toMatch(/Security code {3}\d{5}/);
    // The other direction was delivered, this one was not.
    expect(inboxOf('server')).toHaveLength(1);
    expect(inboxOf('laptop')).toHaveLength(0);

    const retry = await cli(adminDir, ['admin', 'distribute', uuidOf('server')], pass, { ask: yes });
    expect(retry.code, retry.err).toBe(0);
    expect(inboxOf('laptop')).toHaveLength(1);
    expect(inboxOf('server')).toHaveLength(1);
    // The one already there is reported, not an error.
    expect(retry.out).toMatch(/already/i);
  });

  it('a second `distribute` changes nothing: same ids, no duplicate, exit 0', async () => {
    await enroll('laptop');
    await enroll('server');
    const before = inboxOf('laptop').map((d) => d.id);
    const again = await cli(adminDir, ['admin', 'distribute', 'server'], pass);
    expect(again.code, again.err).toBe(0);
    expect(inboxOf('laptop').map((d) => d.id)).toEqual(before);
    expect(inboxOf('server')).toHaveLength(1);
  });

  it('stops at the first sign that the relay cannot be used (revoked admin token) instead of repeating the error for every peer', async () => {
    await enroll('laptop');
    relay.force(`/api/machines/${uuidOf('laptop')}/inbox`, 401, { success: false, error: 'unauthorized', message: 'revoked' }, {}, 'PUT');
    const { result } = await enroll('server');
    expect(result.code).toBe(1);
    expect(inboxPuts()).toHaveLength(1);
    expect(result.err).toMatch(/machine admin login/);
    expect(result.err).toContain(`machine admin distribute ${uuidOf('server')}`);
  });
});

describe('machine admin distribute', () => {
  it('needs the machine, a known one; with no admin relay token it still signs and names the machines it could not reach (exit 0)', async () => {
    expect((await cli(adminDir, ['admin', 'distribute'])).code).toBe(2);
    const unknown = await cli(adminDir, ['admin', 'distribute', 'nobody'], pass);
    expect(unknown.code).toBe(3);
    await enroll('laptop');
    rmSync(join(adminDir, '_secrets_', 'relay-admin.json'));
    const noToken = await cli(adminDir, ['admin', 'distribute', 'laptop'], pass);
    expect(noToken.code, noToken.err).toBe(0);
    expect(noToken.out).toMatch(/offline, not told yet/);
    expect(noToken.out).toContain(`machine admin distribute ${uuidOf('laptop')}`);
  });

  it('a wrong passphrase sends nothing', async () => {
    await enroll('laptop');
    await enroll('server');
    const before = inboxPuts().length;
    const r = await cli(adminDir, ['admin', 'distribute', 'server'], async () => 'wrong passphrase');
    expect(r.code).toBe(1);
    expect(inboxPuts().length).toBe(before);
  });

  it('the passphrase prompt obeys --prompt-timeout like the other admin commands', async () => {
    await enroll('laptop');
    await enroll('server');
    const r = await cli(adminDir, ['admin', 'distribute', 'server', '--prompt-timeout', '5'], pass);
    expect(r.code, r.err).toBe(0);
    const never = await cli(adminDir, ['admin', 'distribute', 'server', '--prompt-timeout', '0'], pass);
    expect(never.code).toBe(2);
  });
});

describe('machine admin distribute on the admin machine itself', () => {
  it('says there is nothing to distribute to itself, exit 0, nothing sent, by name or by uuid', async () => {
    await enroll('laptop');
    const mark = relay.requests.length;
    for (const ref of ['desktop', uuidOf('desktop')]) {
      const r = await cli(adminDir, ['admin', 'distribute', ref], pass);
      expect(r.code, r.err).toBe(0);
      expect(r.out).toMatch(/this is the admin machine itself: nothing to distribute to itself/);
    }
    expect(relay.requests.length).toBe(mark);
  });
});

describe('re-approving a machine that is already known', () => {
  it('same identity key (a renewal): the peers get the new registration, with a higher serial, exactly like a new machine', async () => {
    await enroll('laptop');
    await enroll('server');
    const before = (verified('server', inboxOf('server')[0]?.document) as unknown as { registration: SignedRegistration['body'] }).registration;
    const { result } = await enroll('laptop', { again: 1 });
    expect(result.code, result.err).toBe(0);
    const docs = inboxOf('server').map((d) => verified('server', d.document) as unknown as { ok: boolean; kind: string; registration: SignedRegistration['body'] });
    expect(docs).toHaveLength(2);
    const renewed = docs.filter((d) => d.ok && d.kind === 'peer' && d.registration.uuid === uuidOf('laptop')).map((d) => d.registration.serial);
    expect(renewed).toHaveLength(2);
    expect(Math.max(...renewed)).toBeGreaterThan(before.serial);
    expect(inboxOf('laptop')).toHaveLength(2);
    expect(result.out).toMatch(/2 document\(s\) stored by the relay for 1 machine/);
  });

  it('the admin machine itself (self-approval renewal): every peer gets the new registration of the admin machine, sealed with the pair secret it already shares with it', async () => {
    const first = await enroll('desktop');
    expect(first.result.code, first.result.err).toBe(0);
    await enroll('laptop');
    await enroll('server');
    const mark = inboxPuts().length;
    const renewal = await enroll('desktop', { again: 1 });
    expect(renewal.result.code, renewal.result.err).toBe(0);
    expect(inboxPuts().length - mark).toBe(2);
    const adminNetwork = loadNetwork(adminDir, nowSeconds());
    for (const name of ['laptop', 'server']) {
      const about = inboxOf(name)
        .map((d) => verified(name, d.document))
        .filter((v) => v.ok && v.kind === 'peer' && v.registration.uuid === uuidOf('desktop'));
      expect(about).toHaveLength(1);
      const doc = about[0];
      if (!doc || !doc.ok || doc.kind !== 'peer') throw new Error('expected a verified peer document about the admin machine');
      expect(doc.registration.identityPublicKey).toBe(exportMachineInfo(adminDir).identityPublicKey);
      // The pair secret of the admin with this machine does not change: both sides keep agreeing.
      expect(openPairSecret(doc, readMachine(dirOf(name)).identity.privateKeyPkcs8)).toBe(adminNetwork.directory.find(uuidOf(name))?.pairSecret.toString('base64url'));
    }
    expect(renewal.result.out).toMatch(/2 document\(s\) stored by the relay for 2 machine/);
    // The admin machine is not in its own inbox.
    expect(inboxOf('desktop')).toHaveLength(0);
  });

  it('the admin machine renewing with nobody else yet: nothing is sent and nothing is claimed', async () => {
    await enroll('desktop');
    const { result } = await enroll('desktop', { again: 1 });
    expect(result.code, result.err).toBe(0);
    expect(inboxPuts()).toHaveLength(0);
  });

  it('a different identity key while the relay says the uuid is NOT bound (uuidBound false): refused before anything is asked, signed or sent', async () => {
    await enroll('laptop');
    await enroll('server');
    const decisionsBefore = relay.requests.filter((q) => q.path.endsWith('/decision')).length;
    const putsBefore = inboxPuts().length;
    const asked: string[] = [];
    const other = generateSigningKeyPair().publicKey;
    const { result } = await enroll('laptop', { again: 1, identityPublicKey: other, ask: async (l) => (asked.push(l), 'y') });
    expect(result.code).toBe(1);
    expect(result.err).toMatch(/another identity key/);
    expect(result.err).toMatch(/uuid is bound|binds the uuid/);
    expect(asked).toHaveLength(0);
    expect(relay.requests.filter((q) => q.path.endsWith('/decision')).length).toBe(decisionsBefore);
    expect(inboxPuts().length).toBe(putsBefore);
    // The old key is still the one trusted here.
    expect(loadNetwork(adminDir, nowSeconds()).directory.find(uuidOf('laptop'))?.identityPublicKey).toBe(exportMachineInfo(dirOf('laptop')).identityPublicKey);
  });

  describe('on a relay that reports the binding', () => {
    it('a different identity key with uuidBound: warned before the passphrase, replaced locally, peers told, nothing revoked, and the output says so', async () => {
      await enroll('laptop');
      await enroll('server');
      relay.setOwner(uuidOf('laptop'), relay.token);
      const asked: string[] = [];
      const newKey = generateSigningKeyPair().publicKey;
      const { result } = await enroll('laptop', { again: 1, identityPublicKey: newKey, ask: async (l) => (asked.push(l), 'y') });
      expect(result.code, result.err).toBe(0);
      // The risk is told BEFORE the passphrase prompt (one confirmation: the passphrase), never as a separate y/N question.
      expect(asked).toEqual([]);
      expect(result.out + result.err).toMatch(/already bound/);
      expect(result.out + result.err).toMatch(/another identity key|different identity key|other identity key/);
      expect(result.out).toMatch(/old key of "laptop" is replaced on this machine/);
      expect(result.out).toContain('machine admin revoke');
      expect(loadNetwork(adminDir, nowSeconds()).revocations).toEqual([]);
      // The renewal is dated a few seconds ahead (the test clock), hence the later reading date.
      expect(loadNetwork(adminDir, nowSeconds() + 10).directory.find(uuidOf('laptop'))?.identityPublicKey).toBe(newKey);
      // The server learns the new registration (with the new key).
      const keys = inboxOf('server').map((d) => (verified('server', d.document) as unknown as { registration: SignedRegistration['body'] }).registration.identityPublicKey);
      expect(keys).toContain(newKey);
    });
  });
});

describe('machine admin revoke distributes the revocation', () => {
  async function threeMachines() {
    await enroll('laptop');
    await enroll('server');
  }

  it('PUTs a revocation to every other machine, then removes the revoked machine from the relay', async () => {
    await threeMachines();
    relay.setOwner(uuidOf('server'), relay.token);
    const serverUuid = uuidOf('server');
    const mark = relay.requests.length;
    const r = await cli(adminDir, ['admin', 'revoke', 'server'], pass, { ask: yes });
    expect(r.code, r.err).toBe(0);

    const documents = inboxOf('laptop').map((d) => d.document);
    const revocations = documents.map((d) => verified('laptop', d)).filter((v) => v.ok && v.kind === 'revocation');
    expect(revocations).toHaveLength(1);
    const first = revocations[0];
    if (!first || !first.ok || first.kind !== 'revocation') throw new Error('expected a revocation document');
    expect(first.revocation.body.entries.map((e) => e.uuid)).toEqual([serverUuid]);
    // Not to the revoked machine, nor to the admin machine itself.
    expect(inboxOf('server').filter((d) => (d.document as { body: { kind: string } }).body.kind === 'revocation')).toHaveLength(0);
    expect(inboxOf('desktop')).toHaveLength(0);

    const after = relay.requests.slice(mark).map((q) => `${q.method} ${q.path}`);
    const lastPut = after.map((x, i) => (x.startsWith('PUT ') && x.includes('/inbox/') ? i : -1)).reduce((a, b) => Math.max(a, b), -1);
    const deleteAt = after.indexOf(`DELETE /api/machines/${serverUuid}`);
    expect(lastPut).toBeGreaterThanOrEqual(0);
    expect(deleteAt).toBeGreaterThan(lastPut);
    expect(relay.inbox(serverUuid)).toEqual([]);
    // The old "known limit" is gone: the output says who was informed.
    expect(r.out).not.toMatch(/THIS machine only/);
    expect(r.out).toMatch(/laptop +will be told when it is back/);
    expect(r.out).not.toMatch(/relay/i);
  });

  it('a failure is loud with the retry command, the local revocation stands, and the retry finishes the job', async () => {
    await threeMachines();
    relay.force(`/api/machines/${uuidOf('laptop')}/inbox`, 500, { success: false, error: 'store_unavailable', message: 'disk full' }, {}, 'PUT');
    const r = await cli(adminDir, ['admin', 'revoke', 'server'], pass, { ask: yes });
    expect(r.code).toBe(1);
    expect(r.err).toContain('laptop');
    expect(r.err).toContain(`machine admin distribute ${uuidOf('server')}`);
    // Revoked locally all the same.
    expect(loadNetwork(adminDir, nowSeconds()).revocations.map((e) => e.uuid)).toEqual([uuidOf('server')]);
    expect(inboxOf('laptop').filter((d) => (d.document as { body: { kind: string } }).body.kind === 'revocation')).toHaveLength(0);

    // The revoked machine is not in the directory any more: the retry takes its uuid.
    const retry = await cli(adminDir, ['admin', 'distribute', uuidOf('server')], pass);
    expect(retry.code, retry.err).toBe(0);
    expect(inboxOf('laptop').filter((d) => (d.document as { body: { kind: string } }).body.kind === 'revocation')).toHaveLength(1);
    expect(relay.requests.some((q) => q.method === 'DELETE' && q.path === `/api/machines/${uuidOf('server')}`)).toBe(true);
  });

  it('without an admin relay token: revoked locally, the others that cannot be dialled are named offline with the retry, nothing goes to the relay, exit 0', async () => {
    await threeMachines();
    rmSync(join(adminDir, '_secrets_', 'relay-admin.json'));
    const mark = relay.requests.length;
    const r = await cli(adminDir, ['admin', 'revoke', 'server'], pass, { ask: yes });
    // Revoked here (the action stands); the machines that were not reachable are named, which is not a failure.
    expect(r.code, r.err).toBe(0);
    expect(loadNetwork(adminDir, nowSeconds()).revocations.map((e) => e.uuid)).toEqual([uuidOf('server')]);
    expect(relay.requests.length).toBe(mark);
    expect(r.out + r.err).toMatch(/laptop +offline, not told yet/);
    expect(r.out + r.err).not.toMatch(/NOT distributed/);
    expect(r.out + r.err).toContain(`machine admin distribute ${uuidOf('server')}`);
  });
});

describe('policies signed by the admin', () => {
  // A policy is sealed to the identity key of its target: the admin must hold the registration of the target (it approved it).
  beforeEach(async () => {
    await enroll('laptop');
  });
  const draft = () => {
    const file = join(root, 'draft.json');
    writeFileSync(file, JSON.stringify({ v: 1, target: uuidOf('laptop'), version: 1, baseVersion: 0, defaults: [{ shell: 'sh', command: 'echo hi' }], peers: {} }));
    return file;
  };

  it('sign-policy also PUTs a policy document to its target when the admin holds relay credentials', async () => {
    const out = join(root, 'policy.json');
    const r = await cli(adminDir, ['admin', 'sign-policy', draft(), '--out', out], pass);
    expect(r.code, r.err).toBe(0);
    const docs = inboxOf('laptop');
    expect(docs).toHaveLength(1);
    const v = verified('laptop', docs[0]?.document);
    if (!v.ok || v.kind !== 'policy') throw new Error('expected a policy document');
    expect(v.policy.body.version).toBe(1);
    expect(v.body.issuedAt).toBe(v.policy.body.issuedAt);
    // One passphrase for the signature and the document.
    expect(r.err + r.out).toMatch(/stored by the relay/);
    expect(r.err + r.out).not.toMatch(/delivered/);
  });

  it('without relay credentials: the file is written, exit 0, ONE line names the offline target and the command that sends it later, nothing goes to the relay', async () => {
    rmSync(join(adminDir, '_secrets_', 'relay-admin.json'));
    const out = join(root, 'policy.json');
    const mark = relay.requests.length;
    const r = await cli(adminDir, ['admin', 'sign-policy', draft(), '--out', out], pass);
    expect(r.code, r.err).toBe(0);
    expect(relay.requests.length).toBe(mark);
    const lines = (r.err + r.out).split('\n').filter((l) => /offline, not told yet/i.test(l));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('machine admin login');
    expect(lines[0]).toContain(`machine admin distribute --policy ${out}`);
  });

  it('`admin distribute --policy <file>` sends a policy that was signed earlier, and the same file again is idempotent (byte for byte)', async () => {
    // The pairing code of the fake relay is single-use: the stored token is put aside and put back.
    const tokenFile = join(adminDir, '_secrets_', 'relay-admin.json');
    const saved = readFileSync(tokenFile, 'utf8');
    rmSync(tokenFile);
    const out = join(root, 'policy.json');
    await ok(adminDir, ['admin', 'sign-policy', draft(), '--no-distribute', '--out', out], pass);
    expect(inboxOf('laptop')).toHaveLength(0);
    writeFileSync(tokenFile, saved);
    const r = await cli(adminDir, ['admin', 'distribute', '--policy', out], pass);
    expect(r.code, r.err).toBe(0);
    expect(inboxOf('laptop')).toHaveLength(1);
    const again = await cli(adminDir, ['admin', 'distribute', '--policy', out], pass);
    expect(again.code, again.err).toBe(0);
    expect(inboxOf('laptop')).toHaveLength(1);
  });

  it('sign-policy without an admin relay token writes the signed file, names the target offline with the retry, and exits 0', async () => {
    rmSync(join(adminDir, '_secrets_', 'relay-admin.json'));
    const out = join(root, 'offline-policy.json');
    const r = await cli(adminDir, ['admin', 'sign-policy', draft(), '--out', out], pass);
    expect(r.code, r.err).toBe(0);
    expect(existsSync(out)).toBe(true);
    expect(r.err).toMatch(/offline, not told yet: laptop/);
    expect(r.err).toContain(`machine admin distribute --policy ${out}`);
    expect(r.err).not.toMatch(/\[fail\]/);
    expect(inboxOf('laptop')).toHaveLength(0);
  });

  it('sign-policy --no-distribute signs the file alone, says the target is NOT told, exits 0, and sends nothing even when a token exists', async () => {
    const mark = relay.requests.length;
    const out = join(root, 'file-only-policy.json');
    const r = await cli(adminDir, ['admin', 'sign-policy', draft(), '--no-distribute', '--out', out], pass);
    expect(r.code, r.err).toBe(0);
    expect(existsSync(out)).toBe(true);
    expect(r.err).toMatch(/^\[info\] policy NOT distributed \(--no-distribute\)/m);
    expect(r.err).toContain('machine admin distribute --policy');
    expect(relay.requests.length).toBe(mark);
    expect(inboxOf('laptop')).toHaveLength(0);
    const other = await cli(adminDir, ['admin', 'allow', 'laptop', '--no-distribute', '--', 'echo hi'], pass);
    expect(other.code).toBe(2);
    expect(other.err).toMatch(/--no-distribute only applies to .machine admin sign-policy./);
  });

  it('a policy too large for a document is refused with the reason, the signed file is still written', async () => {
    const entries = Array.from({ length: 150 }, (_, i) => ({ shell: 'sh', command: `echo ${String(i).padStart(4, '0')} ${'x'.repeat(100)}` }));
    const peers: Record<string, unknown> = {};
    for (let i = 0; i < 3; i++) peers[`00000000-0000-4000-8000-00000000000${i}`] = entries;
    const file = join(root, 'big.json');
    writeFileSync(file, JSON.stringify({ v: 1, target: uuidOf('laptop'), version: 1, baseVersion: 0, defaults: entries, peers }));
    const out = join(root, 'big-policy.json');
    const r = await cli(adminDir, ['admin', 'sign-policy', file, '--out', out], pass);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/the policy has \d+ entries .*limit 65536/s);
    expect(inboxOf('laptop')).toHaveLength(0);
  });
});

describe('what the relay can read (decision 78: every document is sealed to its addressee)', () => {
  const SECRET_COMMAND = 'echo very-secret-command-text';

  async function networkWithPolicyAndRevocation() {
    await enroll('laptop');
    await enroll('server');
    const file = join(root, 'secret-draft.json');
    writeFileSync(file, JSON.stringify({ v: 1, target: uuidOf('laptop'), version: 1, baseVersion: 0, defaults: [{ shell: 'sh', command: SECRET_COMMAND }], peers: {} }));
    const signed = await cli(adminDir, ['admin', 'sign-policy', file, '--out', join(root, 'secret-policy.json')], pass);
    expect(signed.code, signed.err).toBe(0);
    const revoked = await cli(adminDir, ['admin', 'revoke', 'server'], pass, { ask: yes });
    expect(revoked.code, revoked.err).toBe(0);
  }

  it('no byte the relay received (inbox documents, every request body) holds a command, a shell, a machine name, a registration or a revoked uuid', async () => {
    await networkWithPolicyAndRevocation();
    const puts = relay.requests.filter((q) => q.method === 'PUT' && /\/inbox\//.test(q.path));
    // peer (2), policy (1), revocation (1): the test would be empty otherwise.
    expect(puts.length).toBeGreaterThanOrEqual(4);
    const stored = ['desktop', 'laptop', 'server'].flatMap((name) => inboxOf(name).map((d) => d.document));
    expect(stored.length).toBeGreaterThanOrEqual(3);
    const uuids = ['desktop', 'laptop', 'server'].map(uuidOf);
    for (const document of [...puts.map((q) => q.body), ...stored]) {
      const text = JSON.stringify(document);
      const to = (document as { body: { to: string } }).body.to;
      // The addressee is in clear (the relay routes by it); no OTHER machine appears, so who is revoked and who is paired with whom stays hidden.
      const forbiddenUuids = uuids.filter((u) => u !== to);
      for (const forbidden of ['very-secret-command-text', 'echo ', '"shell"', '"command"', '"defaults"', '"entries"', '"registration"', '"identityPublicKey"', '"name"', 'laptop', 'server', ...forbiddenUuids]) {
        expect(text, `a document sent to the relay must not contain ${forbidden}`).not.toContain(forbidden);
      }
    }
  });

  it('the approval the relay stores for a candidacy is one sealed blob too: no registration, no admin key, no machine name', async () => {
    await enroll('laptop');
    await enroll('server');
    const decisions = relay.requests.filter((q) => q.method === 'PUT' && /\/candidacies\/[^/]+\/decision$/.test(q.path));
    expect(decisions).toHaveLength(2);
    for (const d of decisions) {
      const approval = (d.body as { approval: Record<string, unknown> }).approval;
      expect(Object.keys(approval).sort()).toEqual(['random', 'sealed', 'v']);
      expect(approval.v).toBe(2);
      const text = JSON.stringify(d.body);
      for (const forbidden of ['"registration"', '"self"', '"peers"', 'adminPublicKey', 'adminUuid', 'identityPublicKey', 'laptop', 'server', 'desktop', admin.adminPublicKey, uuidOf('desktop')]) {
        expect(text, `the decision must not contain ${forbidden}`).not.toContain(forbidden);
      }
    }
  });

  it('every stored document is the envelope version 2: the type tag, the addressee, the id and the dates in clear, the payload one sealed blob', async () => {
    await networkWithPolicyAndRevocation();
    const kinds = new Set<string>();
    for (const name of ['laptop', 'server']) {
      for (const d of relay.inbox(uuidOf(name))) {
        const body = (d.document as { body: { v: number; kind: string; to: string; id: string; issuedAt: number; expiresAt: number; payload: Record<string, unknown> } }).body;
        kinds.add(body.kind);
        expect(Object.keys(body).sort()).toEqual(['expiresAt', 'id', 'issuedAt', 'kind', 'payload', 'to', 'v']);
        expect(body.v).toBe(2);
        expect(Object.keys(body.payload)).toEqual(['sealed']);
      }
    }
    expect([...kinds].sort()).toEqual(['notice-recipients', 'peer', 'policy', 'revocation']);
  });

  it('the addressee opens its documents, another machine does not', async () => {
    await networkWithPolicyAndRevocation();
    const policyDoc = inboxOf('laptop').map((d) => d.document).find((d) => (d as { body: { kind: string } }).body.kind === 'policy');
    expect(verified('laptop', policyDoc)).toMatchObject({ ok: true, kind: 'policy' });
    const asServer = verifyInboxDocument(policyDoc, {
      adminPublicKey: admin.adminPublicKey,
      selfUuid: uuidOf('laptop'),
      now: nowSeconds(),
      identityPrivateKeyPkcs8: readMachine(dirOf('server')).identity.privateKeyPkcs8,
    });
    expect(asServer).toMatchObject({ ok: false, reason: 'cannot-open' });
  });

  it('a policy for a machine this admin holds no registration for is refused before anything is sent, naming the fix', async () => {
    await enroll('laptop');
    const file = join(root, 'stranger.json');
    writeFileSync(file, JSON.stringify({ v: 1, target: '99999999-9999-4999-8999-999999999999', version: 1, baseVersion: 0, defaults: [{ shell: 'sh', command: 'echo hi' }], peers: {} }));
    const mark = inboxPuts().length;
    const r = await cli(adminDir, ['admin', 'sign-policy', file, '--out', join(root, 'stranger-policy.json')], pass);
    expect(inboxPuts().length).toBe(mark);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/registration/);
    expect(r.err).toMatch(/no plaintext|sealed/i);
  });

  it('the id of a sealed document differs from the id an older admin build gave the same content (a clear document waiting under the old id cannot hide the sealed one)', async () => {
    await networkWithPolicyAndRevocation();
    const policyDoc = inboxOf('laptop').map((d) => d.document).find((d) => (d as { body: { kind: string } }).body.kind === 'policy') as { body: { id: string } };
    const signed = JSON.parse(readFileSync(join(root, 'secret-policy.json'), 'utf8')) as { body: { target: string; version: number }; signature: string };
    expect(policyDoc.body.id).not.toBe(documentId(`policy:${signed.body.target}:${signed.body.version}:${signed.signature}`));
  });
});

describe('HELP', () => {
  it('names distribute, and says that approve, revoke and sign-policy use the relay', async () => {
    const r = await cli(adminDir, ['--help']);
    expect(r.out).toMatch(/admin distribute <machine\|uuid>/);
    expect(r.out).toMatch(/admin distribute --policy <signed\.json>/);
    expect(r.out).toMatch(/other peers are told about the new machine through the\s+relay/);
    expect(r.out).toMatch(/removes the revoked\s+machine from the relay/);
  });
});

describe('what the admin is told', () => {
  it('says "stored by the relay", never "delivered": the relay holds the document until the machine reads it', async () => {
    await enroll('laptop');
    const { result } = await enroll('server');
    expect(result.out).toMatch(/document\(s\) stored by the relay for 1 machine/);
    expect(result.out).not.toMatch(/delivered/i);
  });

  it('says that the documents are sealed and what a machine on an older build does with them, since the admin cannot know the version of the targets', async () => {
    await enroll('laptop');
    const { result } = await enroll('server');
    const lines = result.out.split('\n').filter((l) => /sealed/.test(l));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/\[info\]/);
    // The consequence for an older machine, the fix on that machine, and the retry on this one.
    expect(lines[0]).toMatch(/older build/);
    expect(lines[0]).toMatch(/machine cli update/);
    expect(lines[0]).toMatch(/machine admin distribute/);
  });

  it('prints nothing about sealing when nothing was stored (no other peer yet)', async () => {
    const { result } = await enroll('laptop');
    expect(result.out).not.toMatch(/sealed/);
  });
});
