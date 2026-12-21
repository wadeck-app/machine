import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newCandidacyRandom, verifyInboxDocument } from '@wadeck-app/machine-core';
import { aliasesFile, readAliasesList } from './aliasesStore.js';
import { createDocumentApplier } from './documentApply.js';
import { startFakeRelay, type FakeRelay } from './fakeRelay.js';
import { readMachine } from './identity.js';
import { exportMachineInfo } from './network.js';
import { cli, makeAdmin, ok, type TestAdmin } from './testing.js';

// Decision 116 (limit removed, D-alias-on-approval): `machine admin approve` also delivers the CURRENT network aliases to the new machine, like the notice recipients.

let root: string;
let adminDir: string;
let relay: FakeRelay;
let admin: TestAdmin;

const yes = async () => 'y';
const pass = async () => admin.passphrase;
const dirOf = (name: string) => join(root, name);
const uuidOf = (name: string) => readMachine(dirOf(name)).uuid;
const nowSeconds = () => Math.floor(Date.now() / 1000);

async function enroll(name: string) {
  const info = exportMachineInfo(dirOf(name));
  const id = `cand-${name}`;
  relay.addCandidacy(id, { name: info.name, hostname: 'h', identityPublicKey: info.identityPublicKey, random: newCandidacyRandom(), uuid: info.uuid });
  return cli(adminDir, ['admin', 'approve', id, '--relay', relay.url], pass, { ask: yes });
}

const aliasDocs = (name: string) => relay.inbox(uuidOf(name)).filter((d) => (d.document as { body: { kind: string } }).body.kind === 'aliases');
const verified = (name: string, document: unknown) =>
  verifyInboxDocument(document, { adminPublicKey: admin.adminPublicKey, selfUuid: uuidOf(name), now: nowSeconds(), identityPrivateKeyPkcs8: readMachine(dirOf(name)).identity.privateKeyPkcs8 });

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-approve-aliases-'));
  adminDir = dirOf('desktop');
  for (const name of ['desktop', 'laptop', 'server']) {
    mkdirSync(dirOf(name));
    await ok(dirOf(name), ['init', '--name', name]);
  }
  relay = await startFakeRelay();
  admin = makeAdmin(adminDir);
  await ok(adminDir, ['admin', 'login', '87654321', '--full-access', '--relay', relay.url]);
  expect((await enroll('laptop')).code).toBe(0);
});
afterEach(async () => {
  await relay.close();
  rmSync(root, { recursive: true, force: true });
});

const setAlias = async () => {
  const r = await cli(adminDir, ['admin', 'alias', 'set', 'box', 'laptop'], pass, { ask: yes });
  expect(r.code, r.err).toBe(0);
};

describe('machine admin approve delivers the stored network aliases to the new machine', () => {
  it('with a stored list: the new machine gets exactly that signed list (same serial and signature), nothing is signed or changed here', async () => {
    await setAlias();
    const stored = readAliasesList(adminDir, admin.adminPublicKey);
    const before = readFileSync(aliasesFile(adminDir), 'utf8');
    const r = await enroll('server');
    expect(r.code, r.err).toBe(0);
    const docs = aliasDocs('server');
    expect(docs).toHaveLength(1);
    const v = verified('server', docs[0]?.document);
    expect(v).toMatchObject({ ok: true, kind: 'aliases' });
    if (v.ok && v.kind === 'aliases') {
      expect(v.aliases.signature).toBe(stored?.signature);
      expect(v.aliases.body.serial).toBe(stored?.body.serial);
      expect(v.aliases.body.entries).toEqual([{ alias: 'box', uuid: uuidOf('laptop') }]);
    }
    // Hard rule 4: the approval never creates or alters an alias.
    expect(readFileSync(aliasesFile(adminDir), 'utf8')).toBe(before);
    // The relay never reads an alias.
    expect(JSON.stringify(docs[0]?.document)).not.toContain('"box"');
  });

  it('the new machine installs the list and resolves the alias like the rest of the network', async () => {
    await setAlias();
    expect((await enroll('server')).code).toBe(0);
    await ok(dirOf('server'), ['admin', 'pin', join(adminDir, 'admin.json')]);
    const apply = createDocumentApplier({ configDir: dirOf('server'), self: readMachine(dirOf('server')), now: nowSeconds });
    const statuses = relay.inbox(uuidOf('server')).map((e) => apply(e.document).status);
    expect(statuses).toContain('installed');
    const resolved = await cli(dirOf('server'), ['resolve', 'box']);
    expect(resolved.code, resolved.err).toBe(0);
    expect(resolved.out).toContain(uuidOf('laptop'));
  });

  it('the report counts the aliases document with the others and an old machine gets no second copy', async () => {
    await setAlias();
    const before = aliasDocs('laptop').length;
    const r = await enroll('server');
    expect(r.code, r.err).toBe(0);
    expect(aliasDocs('laptop')).toHaveLength(before);
    // peer (x2) + notice recipients (x2) + aliases (x1) were stored.
    expect(r.out).toMatch(/waiting: not reachable, the relay holds it until it returns/);
  });

  it('without a stored list: no aliases document, and nothing alarming is said', async () => {
    const r = await enroll('server');
    expect(r.code, r.err).toBe(0);
    expect(aliasDocs('server')).toHaveLength(0);
    expect(r.out + r.err).not.toMatch(/alias/i);
  });

  it('`machine admin distribute <machine>` sends it again idempotently (same id, no duplicate)', async () => {
    await setAlias();
    expect((await enroll('server')).code).toBe(0);
    const again = await cli(adminDir, ['admin', 'distribute', 'server', '--relay', relay.url], pass, { ask: yes });
    expect(again.code, again.err).toBe(0);
    expect(aliasDocs('server')).toHaveLength(1);
  });

  it('a damaged stored list is loud (the approval stands, the machine and the fix are named, exit 1), never silently skipped', async () => {
    await setAlias();
    writeFileSync(aliasesFile(adminDir), '{ not json');
    const r = await enroll('server');
    expect(r.code).toBe(1);
    expect(r.err).toContain('aliases.json');
    expect(r.err).toContain('server');
    expect(r.err).toContain('machine admin distribute');
    expect(aliasDocs('server')).toHaveLength(0);
  });
});
