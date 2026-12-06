import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkPolicySize, signPolicy, type PolicyBody, type PolicyEntry } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readAdminPin, unlockAdminKey } from './admin.js';
import { recordSignedPolicy } from './adminAllow.js';
import { startFakeRelay, type FakeRelay } from './fakeRelay.js';
import { readMachine } from './identity.js';
import { cli, fakeTiming, ok, openDocumentFor } from './testing.js';

// `machine admin allow`: expired entries are dropped from the policy it builds (before the 16 KiB check of the sealed document), and
// `--prune-expired` signs a policy without them and nothing else (hold-for-approval.md, "Size cap"). Dropping an expired entry widens nothing.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const MACHINE_CODE = '12345678';
const SECOND_CODE = '22223333';
const ADMIN_CODE = '87654321';
const yes = async () => 'y';
const forbidden = (what: string) => async (): Promise<string> => {
  throw new Error(`${what} must not be asked`);
};

let root: string;
let a: string;
let b: string;
let relay: FakeRelay;
let passphrase: string;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-prune-'));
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

async function twoMachines(): Promise<void> {
  await ok(a, ['init', '--name', 'desktop']);
  const init = await ok(a, ['admin', 'init', '--generate']);
  passphrase = /passphrase[^\n]*\n\s*([A-Z0-9 -]{20,})/i.exec(init.err)?.[1]?.trim() ?? '';
  await ok(a, ['admin', 'login', ADMIN_CODE, '--full-access', '--relay', relay.url]);
  const first = await cli(a, ['join', MACHINE_CODE, '--relay', relay.url], async () => passphrase, { timing: fakeTiming(), ask: forbidden('a question') });
  expect(first.code, first.err).toBe(0);
  await ok(b, ['init', '--name', 'laptop']);
  await ok(b, ['join', SECOND_CODE, '--relay', relay.url, '--no-wait']);
  const approved = await cli(a, ['admin', 'approve', '--relay', relay.url], async () => passphrase, { ask: yes });
  expect(approved.code, approved.err).toBe(0);
  const joined = await cli(b, ['join', '--resume'], undefined, { timing: fakeTiming(), ask: yes });
  expect(joined.code, joined.err).toBe(0);
}

const now = (): number => Math.floor(Date.now() / 1000);
const expired = (i: number): PolicyEntry => ({ shell: SHELL, command: `systemctl status some-long-service-name-${i}.service ${"x".repeat(700)}`, limits: { expiresAt: now() - 3600 - i } });
const live = (i: number): PolicyEntry => ({ shell: SHELL, command: `echo live ${i}`, limits: { expiresAt: now() + 86_400 } });

/** The policy last signed here for laptop (the base of the next edit), as `machine admin allow` would have recorded it. */
async function recordPolicy(defaults: PolicyEntry[]): Promise<PolicyBody> {
  const pin = readAdminPin(a);
  const body: PolicyBody = { v: 1, target: readMachine(b).uuid, version: 7, baseVersion: 6, adminKeyId: pin.adminKeyId, issuedAt: now() - 7200, notBefore: now() - 7200, notAfter: now() + 86_400, defaults, peers: {} };
  const pair = await unlockAdminKey(a, async () => passphrase);
  recordSignedPolicy(a, signPolicy(body, pair.privateKeyPkcs8));
  return body;
}

type PolicyDoc = { body: { kind: string; payload: { body: { version: number; defaults: PolicyEntry[] } } } };
const policyDocs = (): PolicyDoc[] =>
  relay
    .inbox(readMachine(b).uuid)
    .map((d) => d.document as unknown as { body: PolicyDoc['body'] })
    .filter((d) => d.body.kind === 'policy')
    .map((d) => ({ body: { ...d.body, payload: openDocumentFor(b, d) as PolicyDoc['body']['payload'] } }));

describe('machine admin allow <machine> --prune-expired', () => {
  it('signs the policy without its expired entries and nothing else, and says how many were removed', async () => {
    await twoMachines();
    await recordPolicy([expired(1), live(1), { shell: SHELL, command: 'uptime' }, expired(2), expired(3)]);
    const r = await cli(a, ['admin', 'allow', 'laptop', '--prune-expired'], async () => passphrase, { ask: yes });
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/version 7 -> 8/);
    expect(r.out).toMatch(/also removed 3 expired entries \(they could no longer run anything\), nothing to do:/);
    expect(r.out).toMatch(/expired .+ ago/);
    const docs = policyDocs();
    expect(docs).toHaveLength(1);
    expect((docs[0] as PolicyDoc).body.payload.body.defaults.map((e) => e.command)).toEqual(['echo live 1', 'uptime']);
  });

  it('nothing expired: nothing is signed or asked, and it says so', async () => {
    await twoMachines();
    await recordPolicy([live(1), { shell: SHELL, command: 'uptime' }]);
    const r = await cli(a, ['admin', 'allow', 'laptop', '--prune-expired'], forbidden('the passphrase'), { ask: forbidden('a confirmation') });
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/no expired entry/);
    expect(policyDocs()).toHaveLength(0);
  });

  it('cannot be combined with a command, --remove, --list, --renew or a lifetime: it changes nothing else', async () => {
    await twoMachines();
    for (const extra of [['--remove'], ['--list'], ['--renew'], ['--times', '2'], ['--', 'uptime']]) {
      const r = await cli(a, ['admin', 'allow', 'laptop', '--prune-expired', ...extra]);
      expect(r.code, extra.join(' ')).toBe(2);
      expect(r.err, extra.join(' ')).toMatch(/--prune-expired/);
    }
    const stray = await cli(a, ['status', '--prune-expired']);
    expect(stray.code).toBe(2);
    expect(stray.err).toMatch(/--prune-expired only applies to `machine admin allow/);
  });

  it('is documented in the help of admin allow', async () => {
    const r = await cli(a, ['admin', 'allow', '--help']);
    expect(r.out).toMatch(/--prune-expired/);
  });
});

describe('machine admin allow: a policy over the old 16 KiB cap (the relay takes 64 KiB now)', () => {
  it('is signed and sent, and says before the passphrase that a target on an older build refuses it', async () => {
    await twoMachines();
    await recordPolicy(Array.from({ length: 150 }, (_, i): PolicyEntry => ({ shell: SHELL, command: `echo live ${i} `.padEnd(110, 'x') })));
    const r = await cli(a, ['admin', 'allow', 'laptop', '--shell', SHELL, '--', 'echo', 'new'], async () => passphrase, { ask: yes });
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/older build \(limit 16 KiB\).*machine cli update/);
    expect(policyDocs()).toHaveLength(1);
  });
});

describe('machine admin allow with 100 expired and 5 live entries (the policy was too large to sign)', () => {
  it('drops the expired entries before the size check, signs, sends, and says how many were removed', async () => {
    await twoMachines();
    const base = await recordPolicy([...Array.from({ length: 100 }, (_, i) => expired(i)), ...Array.from({ length: 5 }, (_, i) => live(i))]);
    // Fixture guard: as recorded it cannot be sent, so the test proves the pruning and not a small policy.
    expect(checkPolicySize(base, 'laptop').over).toBe(true);
    const r = await cli(a, ['admin', 'allow', 'laptop', '--shell', SHELL, '--', 'echo', 'new'], async () => passphrase, { ask: yes });
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/also removed 100 expired entries \(they could no longer run anything\), nothing to do:/);
    expect(r.out).toMatch(/\.\.\. and 97 more/);
    expect(r.err).not.toMatch(/too large/);
    const docs = policyDocs();
    expect(docs).toHaveLength(1);
    expect((docs[0] as PolicyDoc).body.payload.body.defaults).toHaveLength(6);
  });
});
