import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { keyId, newCandidacyRandom, NO_EXPIRY_SECONDS, openPairSecret, parseJsonObject, signRegistration, signRevocation, verifyInboxDocument } from '@wadeck-app/machine-core';
import { readAdminPin, unlockAdminKey } from './admin.js';
import type { CliLog } from './cliLog.js';
import { createDocumentApplier } from './documentApply.js';
import { startFakeRelay, type FakeRelay } from './fakeRelay.js';
import { identityFile, readMachine, readNameSerial, readSelfRegistration } from './identity.js';
import { exportMachineInfo, importPeer, installRevocation, loadNetwork } from './network.js';
import { cli, makeAdmin, ok, type TestAdmin } from './testing.js';

// Decision 120: `machine admin rename` of THIS machine (user order 2026-11-29: every machine is renameable, the one the admin types on included).

let root: string;
let adminDir: string;
let relay: FakeRelay;
let admin: TestAdmin;

const yes = async () => 'y';
const pass = async () => admin.passphrase;
const dirOf = (name: string) => join(root, name);
const uuidOf = (name: string) => readMachine(dirOf(name)).uuid;
const nowSeconds = () => Math.floor(Date.now() / 1000);
const identityKeyOf = (dir: string) => readMachine(dir).identity.publicKey;

async function enroll(name: string) {
  const info = exportMachineInfo(dirOf(name));
  const id = `cand-${name}`;
  relay.addCandidacy(id, { name: info.name, hostname: 'h', identityPublicKey: info.identityPublicKey, random: newCandidacyRandom(), uuid: info.uuid });
  const result = await cli(adminDir, ['admin', 'approve', id, '--relay', relay.url], pass, { ask: yes });
  if (result.code !== 0) {
    throw new Error(`approve ${name} failed: ${result.err}`);
  }
}

/** What a real peer holds after its approval: the admin key pinned and the registration of the admin machine (its own serial and expiry) with the pair secret the admin keeps for it. */
async function peerHoldsAdmin(name: string) {
  await ok(dirOf(name), ['admin', 'pin', join(adminDir, 'admin.json')]);
  const key = await unlockAdminKey(adminDir, pass);
  const issuedAt = nowSeconds() - 86_400 * 30;
  const registration = signRegistration(
    { v: 1, uuid: uuidOf('desktop'), name: 'desktop', identityPublicKey: identityKeyOf(adminDir), serial: issuedAt, validFrom: issuedAt, validTo: issuedAt + NO_EXPIRY_SECONDS, adminKeyId: readAdminPin(adminDir).adminKeyId },
    key.privateKeyPkcs8,
  );
  const secret = loadNetwork(adminDir, nowSeconds()).directory.find(uuidOf(name))?.pairSecret.toString('base64url') as string;
  importPeer(dirOf(name), { registration, pairSecret: secret }, { now: nowSeconds() });
  return { registration, secret };
}

async function rename(args: string[], answer = 'y') {
  const asked: string[] = [];
  // The command log as a fake: the facts the screen no longer prints reach it through out.detail.
  const details: string[] = [];
  const log: CliLog = { output: () => undefined, detail: (t) => void details.push(t), path: join(root, 'logs', 'fake.ndjson'), finish: () => undefined };
  let passphrases = 0;
  const result = await cli(
    adminDir,
    ['admin', 'rename', ...args],
    async () => {
      passphrases++;
      return admin.passphrase;
    },
    { ask: async (label) => (asked.push(label), answer), log },
  );
  return { ...result, asked, passphrases, details: details.join('\n') };
}

let baseline = 0;
const inboxPuts = () => relay.requests.slice(baseline).filter((q) => q.method === 'PUT' && /\/inbox\//.test(q.path));
const inboxOf = (name: string) => relay.inbox(uuidOf(name));
const verified = (name: string, document: unknown) =>
  verifyInboxDocument(document, { adminPublicKey: admin.adminPublicKey, selfUuid: uuidOf(name), now: nowSeconds(), identityPrivateKeyPkcs8: readMachine(dirOf(name)).identity.privateKeyPkcs8 });
const secretOf = (name: string) => loadNetwork(adminDir, nowSeconds()).directory.find(uuidOf(name))?.pairSecret.toString('base64url');

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-rename-self-'));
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
  baseline = relay.requests.length;
});
afterEach(async () => {
  await relay.close();
  rmSync(root, { recursive: true, force: true });
});

describe('machine admin rename of THIS machine: what the admin sees, signs and keeps', () => {
  it('works by name and by uuid; shows old -> new, uuid and the new expiry before the y/N; asks the passphrase once', async () => {
    const r = await rename(['desktop', 'main']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('"desktop" -> "main" (this machine: its trust is renewed on every peer, no expiry)');
    expect(r.out).not.toContain(uuidOf('desktop'));
    expect(r.details).toContain(uuidOf('desktop'));
    expect(r.details).toMatch(/registration +no expiry \(until you revoke it\)/);
    expect(r.details).toMatch(/replaces every registration its peers hold/);
    // M2 (decision 130): the renewal of the trust is said plainly before the y/N, with no date and no number of days, and never called "the same expiry".
    // Whole numbers only: the output also holds random ids and codes that can contain "365" by chance.
    expect(r.out).not.toMatch(/\b365\b|\b36500\b|until \d{4}-/);
    expect(r.out).not.toMatch(/same expiry|unchanged|never extends/i);
    expect(r.asked[0]).toMatch(/renews/);
    expect(r.asked).toHaveLength(1);
    expect(r.asked[0]).toMatch(/Rename "desktop" to "main".*\[y\/N\]/);
    expect(r.passphrases).toBe(1);
    expect(r.out + r.err).not.toContain(admin.passphrase);
    const again = await rename([uuidOf('desktop'), 'primary']);
    expect(again.code, again.err).toBe(0);
    expect(readMachine(adminDir).name).toBe('primary');
  });

  it('the identity file takes the name and the serial, keeps uuid, keys and creation date; `machine status` shows it at once', async () => {
    const before = readMachine(adminDir);
    const raw = parseJsonObject(readFileSync(identityFile(adminDir), 'utf8'), 'the parsed JSON');
    const r = await rename(['desktop', 'main']);
    expect(r.code, r.err).toBe(0);
    const after = readMachine(adminDir);
    expect(after.name).toBe('main');
    expect(after.uuid).toBe(before.uuid);
    expect(after.createdAt).toBe(before.createdAt);
    expect(after.identity.publicKey).toBe(before.identity.publicKey);
    const written = parseJsonObject(readFileSync(identityFile(adminDir), 'utf8'), 'the parsed JSON');
    expect(written['privateKey']).toBe(raw['privateKey']);
    expect(readNameSerial(adminDir)).toBeGreaterThanOrEqual(nowSeconds() - 5);
    const status = await cli(adminDir, ['status']);
    expect(status.out).toContain('main');
    // The first line of `machine status` is the name (the config directory path below it may contain the old one).
    expect(status.out.split('\n')[0]).toMatch(/^main /);
  });

  it('keeps every pair secret and every peer registration as they were (nothing a session depends on changes)', async () => {
    const before = { laptop: secretOf('laptop'), server: secretOf('server'), keyLaptop: loadNetwork(adminDir, nowSeconds()).directory.find(uuidOf('laptop'))?.identityPublicKey };
    const r = await rename(['desktop', 'main']);
    expect(r.code, r.err).toBe(0);
    expect(secretOf('laptop')).toBe(before.laptop);
    expect(secretOf('server')).toBe(before.server);
    expect(loadNetwork(adminDir, nowSeconds()).directory.find(uuidOf('laptop'))?.identityPublicKey).toBe(before.keyLaptop);
    expect(loadNetwork(adminDir, nowSeconds()).directory.machines().map((m) => m.name).sort()).toEqual(['laptop', 'server']);
  });

  it('a "no" signs nothing, asks no passphrase, sends nothing, keeps the name', async () => {
    const r = await rename(['desktop', 'main'], 'n');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/Nothing was signed/);
    expect(r.passphrases).toBe(0);
    expect(inboxPuts()).toHaveLength(0);
    expect(readMachine(adminDir).name).toBe('desktop');
  });

  it('refuses before anything is asked: same name, a name used by another machine, a lookalike, an alias of another machine, a name without a letter', async () => {
    expect((await cli(adminDir, ['admin', 'alias', 'set', 'big', 'server'], pass, { ask: yes })).code).toBe(0);
    baseline = relay.requests.length;
    for (const [name, message] of [
      ['laptop', /already used by machine "laptop"/],
      ['lap-top', /only by hyphens/],
      ['big', /network alias of another machine .server./],
      ['!!!', /letter or digit/],
    ] as const) {
      const r = await rename(['desktop', name]);
      expect(r.code, `${name}: ${r.out}${r.err}`).toBe(1);
      expect(r.err, name).toMatch(message);
      expect(r.asked).toHaveLength(0);
      expect(r.passphrases).toBe(0);
    }
    expect(inboxPuts()).toHaveLength(0);
    expect(readMachine(adminDir).name).toBe('desktop');
  });
});

describe('machine admin rename of THIS machine: what is sent', () => {
  it('every peer gets ONE peer document about this machine (new name, new serial, same key) sealing the pair secret the admin already keeps for it; nobody gets a self-registration', async () => {
    const secrets = { laptop: secretOf('laptop'), server: secretOf('server') };
    const r = await rename(['desktop', 'main']);
    expect(r.code, r.err).toBe(0);
    for (const name of ['laptop', 'server'] as const) {
      const docs = inboxOf(name).map((d) => verified(name, d.document)).filter((v) => v.ok);
      expect(docs.filter((v) => v.ok && v.kind === 'self-registration')).toHaveLength(0);
      const about = docs.filter((v) => v.ok && v.kind === 'peer' && v.registration.uuid === uuidOf('desktop') && v.registration.name === 'main');
      expect(about, name).toHaveLength(1);
      const doc = about[0];
      if (!doc || !doc.ok || doc.kind !== 'peer') {
        throw new Error('expected a peer document');
      }
      expect(doc.registration.identityPublicKey).toBe(identityKeyOf(adminDir));
      expect(doc.registration.serial).toBe(readNameSerial(adminDir));
      expect(openPairSecret(doc, readMachine(dirOf(name)).identity.privateKeyPkcs8)).toBe(secrets[name]);
    }
    // The admin machine is not told about itself.
    expect(inboxOf('desktop')).toHaveLength(0);
    expect(r.out + r.err).not.toContain(secrets.laptop as string);
  });

  it('end to end: a peer that applies the document knows the new name and keeps the SAME pair secret; a peer that sleeps keeps the old registration and the very same secret, so both agree with the admin machine', async () => {
    const held = { laptop: await peerHoldsAdmin('laptop'), server: await peerHoldsAdmin('server') };
    const r = await rename(['desktop', 'main']);
    expect(r.code, r.err).toBe(0);
    // laptop reads its inbox; server sleeps.
    const apply = createDocumentApplier({ configDir: dirOf('laptop'), self: readMachine(dirOf('laptop')), now: nowSeconds });
    for (const entry of inboxOf('laptop')) expect(['installed', 'already-installed'], JSON.stringify(entry)).toContain(apply(entry.document).status);
    const laptopView = loadNetwork(dirOf('laptop'), nowSeconds()).directory.find(uuidOf('desktop'));
    expect(laptopView?.name).toBe('main');
    expect(laptopView?.pairSecret.toString('base64url')).toBe(held.laptop.secret);
    expect(laptopView?.pairSecret.toString('base64url')).toBe(secretOf('laptop'));
    const serverView = loadNetwork(dirOf('server'), nowSeconds()).directory.find(uuidOf('desktop'));
    expect(serverView?.name).toBe('desktop');
    expect(serverView?.pairSecret.toString('base64url')).toBe(secretOf('server'));
    expect(serverView?.identityPublicKey).toBe(laptopView?.identityPublicKey);
    // It wakes up later and reads the same document from its inbox: it then knows the new name too.
    const wake = createDocumentApplier({ configDir: dirOf('server'), self: readMachine(dirOf('server')), now: nowSeconds });
    for (const entry of inboxOf('server')) expect(['installed', 'already-installed']).toContain(wake(entry.document).status);
    expect(loadNetwork(dirOf('server'), nowSeconds()).directory.find(uuidOf('desktop'))?.name).toBe('main');
    // The old registration, replayed, never replaces the new one.
    importPeer(dirOf('server'), { registration: held.server.registration, pairSecret: held.server.secret }, { now: nowSeconds() });
    expect(loadNetwork(dirOf('server'), nowSeconds()).directory.find(uuidOf('desktop'))?.name).toBe('main');
  });

  it('a delivery that fails is loud with the exact retry command, the rename stands on this machine, and the retry (same name twice) finishes the job without signing again', async () => {
    relay.force(`/api/machines/${uuidOf('server')}/inbox`, 500, { success: false, error: 'store_unavailable', message: 'disk full' }, {}, 'PUT');
    const r = await rename(['desktop', 'main']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/server/);
    expect(r.err).toMatch(/disk full/);
    expect(r.err).toContain('machine admin rename main main');
    expect(r.err).toMatch(/the rename stands/);
    expect(readMachine(adminDir).name).toBe('main');
    const serial = readNameSerial(adminDir);
    const retry = await rename(['main', 'main']);
    expect(retry.code, retry.err).toBe(0);
    expect(retry.out).toMatch(/already named "main": sending the documents of the rename again/);
    expect(inboxOf('server').some((d) => verified('server', d.document).ok)).toBe(true);
    expect(readNameSerial(adminDir)).toBe(serial);
  });

  it('without an admin relay token the rename stands, the peers that cannot be dialled are named offline with the retry, and the exit is 0 (relay-free.md section 10)', async () => {
    rmSync(join(adminDir, '_secrets_', 'relay-admin.json'), { force: true });
    const r = await rename(['desktop', 'main']);
    expect(r.code, r.err).toBe(0);
    expect(r.err + r.out).toMatch(/not told yet/);
    expect(r.err + r.out).not.toMatch(/NOT distributed/);
    expect(r.err + r.out).toContain('machine admin rename main main');
    expect(readMachine(adminDir).name).toBe('main');
  });

  it('the same name twice on a machine that was never renamed says there is nothing to send, and signs nothing', async () => {
    const r = await rename(['desktop', 'desktop']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/nothing to send/);
    expect(r.passphrases).toBe(0);
    expect(inboxPuts()).toHaveLength(0);
  });
});

describe('machine admin rename of THIS machine: retry guards and peers that are not told', () => {
  const ownRevocation = async (serial: number) => {
    const key = await unlockAdminKey(adminDir, pass);
    installRevocation(adminDir, signRevocation({ v: 1, adminKeyId: keyId(key.publicKey), issuedAt: nowSeconds(), entries: [{ uuid: uuidOf('desktop'), serial }] }, key.privateKeyPkcs8));
  };

  it('M3: a retry never sends again a registration that a revocation installed here covers, and says so with the fix', async () => {
    expect((await rename(['desktop', 'main'])).code).toBe(0);
    const kept = readSelfRegistration(adminDir);
    if (kept === undefined) {
      throw new Error('test: no self registration kept');
    }
    await ownRevocation(kept.body.serial);
    baseline = relay.requests.length;
    const r = await rename(['main', 'main']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/revocation/);
    expect(r.err).toMatch(/Nothing was sent/);
    expect(r.passphrases).toBe(0);
    expect(inboxPuts()).toHaveLength(0);
  });

  it('M3: a retry refuses a kept registration that a later recorded serial supersedes', async () => {
    expect((await rename(['desktop', 'main'])).code).toBe(0);
    const kept = readSelfRegistration(adminDir);
    if (kept === undefined) {
      throw new Error('test: no self registration kept');
    }
    const raw = parseJsonObject(readFileSync(identityFile(adminDir), 'utf8'), 'the parsed JSON');
    writeFileSync(identityFile(adminDir), `${JSON.stringify({ ...raw, nameSerial: kept.body.serial + 10 }, null, 2)}
`, { mode: 0o600 });
    baseline = relay.requests.length;
    const r = await rename(['main', 'main']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/later|newer|higher serial/);
    expect(r.err).toMatch(/Nothing was sent/);
    expect(r.passphrases).toBe(0);
    expect(inboxPuts()).toHaveLength(0);
  });

  it('M3: after a second rename the retry sends the LATEST registration only', async () => {
    expect((await rename(['desktop', 'main'])).code).toBe(0);
    expect((await rename(['main', 'primary'])).code).toBe(0);
    const latest = readNameSerial(adminDir);
    relay.force(`/api/machines/${uuidOf('server')}/inbox`, 500, { success: false, error: 'store_unavailable', message: 'disk full' }, {}, 'PUT');
    const failing = await rename(['primary', 'primary']);
    expect(failing.code).toBe(1);
    const sent = inboxOf('laptop').map((d) => verified('laptop', d.document)).filter((v) => v.ok && v.kind === 'peer' && v.registration.uuid === uuidOf('desktop'));
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.map((v) => (v.ok && v.kind === 'peer' ? v.registration.serial : -1))).toContain(latest);
  });

  it('L4: a peer whose trust was revoked is named as not told, in the report', async () => {
    expect((await cli(adminDir, ['admin', 'revoke', 'server'], pass, { ask: yes })).code).toBe(0);
    baseline = relay.requests.length;
    const r = await rename(['desktop', 'main']);
    expect(r.code, r.err).toBe(0);
    expect(r.out + r.err).toMatch(/not told: server [(]revoked[)]/);
    expect(inboxOf('server').some((d) => verified('server', d.document).ok && (verified('server', d.document) as { kind?: string }).kind === 'peer' && (verified('server', d.document) as { registration?: { name?: string } }).registration?.name === 'main')).toBe(false);
  });
});
