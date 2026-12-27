import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signPolicy, type PolicyBody, type PolicyEntry } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readAdminPin, unlockAdminKey } from './admin.js';
import { recordInstalled } from './adminAllow.js';
import { startFakeRelay, type FakeRelay } from './fakeRelay.js';
import { readMachine } from './identity.js';
import { cli, fakeTiming, ok, openDocumentFor } from './testing.js';

// MACH-257 / MACH-256: the cap of a policy list is a setting (`machine admin allow <machine> --max-entries <n>`, a whole policy at body version 7), and several
// entries leave a policy in ONE signature (`--remove --index 176,175,31`).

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
  root = mkdtempSync(join(tmpdir(), 'machine-cap-'));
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

/** The target cannot be dialled here: the only question allowed is the explicit choice to build on the last verified copy; the question to SIGN must not come. */
const onlyTheBase = async (label: string): Promise<string> => {
  if (/Sign on the last verified copy/.test(label)) {
    return 'y';
  }
  throw new Error(`a question that must not be asked: ${label}`);
};
const now = (): number => Math.floor(Date.now() / 1000);
const entries = (n: number): PolicyEntry[] => Array.from({ length: n }, (_, i) => ({ shell: SHELL, command: `echo e${i + 1}` }));

/** The policy last signed here for laptop (the base of the next edit), as `machine admin allow` would have recorded it. */
async function recordPolicy(defaults: PolicyEntry[], cap?: number): Promise<PolicyBody> {
  const pin = readAdminPin(a);
  const body: PolicyBody = { v: cap === undefined ? 1 : 7, target: readMachine(b).uuid, version: 7, baseVersion: 6, adminKeyId: pin.adminKeyId, issuedAt: now() - 7200, notBefore: now() - 7200, notAfter: now() + 86_400, defaults, peers: {}, ...(cap === undefined ? {} : { maxEntriesPerList: cap }) };
  const pair = await unlockAdminKey(a, async () => passphrase);
  recordInstalled(a, signPolicy(body, pair.privateKeyPkcs8));
  return body;
}

type PolicyDoc = { body: { kind: string; payload: { body: { v: number; version: number; maxEntriesPerList?: number; defaults: PolicyEntry[] } } } };
const policyDocs = (): PolicyDoc[] =>
  relay
    .inbox(readMachine(b).uuid)
    .map((d) => d.document as unknown as { body: PolicyDoc['body'] })
    .filter((d) => d.body.kind === 'policy')
    .map((d) => ({ body: { ...d.body, payload: openDocumentFor(b, d) as PolicyDoc['body']['payload'] } }));

describe('machine admin allow <machine> --max-entries <n>', () => {
  it('signs a whole policy at body version 7 with the cap, the lists untouched, after y/N and the passphrase, and says what an older build does', async () => {
    await twoMachines();
    await recordPolicy(entries(3));
    const asked: string[] = [];
    const r = await cli(a, ['admin', 'allow', 'laptop', '--max-entries', '800'], async () => passphrase, { ask: async (l) => (asked.push(l), 'y') });
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/cap of a list: 500 -> 800 entries/);
    expect(r.out).toMatch(/older build.*machine cli update/s);
    expect(asked.at(-1)).toMatch(/Set the cap of a list to 800 on "laptop": sign policy version 8/);
    const docs = policyDocs();
    expect(docs).toHaveLength(1);
    expect((docs[0] as PolicyDoc).body.payload.body).toMatchObject({ v: 7, version: 8, maxEntriesPerList: 800 });
    expect((docs[0] as PolicyDoc).body.payload.body.defaults.map((e) => e.command)).toEqual(['echo e1', 'echo e2', 'echo e3']);
  });

  it('a machine with no record that it runs a recent build is WARNED before the question (named, with the fix), nothing is refused', async () => {
    await twoMachines();
    await recordPolicy(entries(2));
    const r = await cli(a, ['admin', 'allow', 'laptop', '--max-entries', '700'], async () => passphrase, { ask: yes });
    expect(r.code, r.err).toBe(0);
    const combined = r.out + r.err;
    expect(combined).toMatch(/\[warn\] nothing recorded here says that "laptop" runs a build that reads policy version 7/);
    expect(combined).toMatch(/run `machine cli update` ON laptop/);
    expect(combined.indexOf('[warn] nothing recorded')).toBeLessThan(combined.indexOf('Signing...'));
  });

  it('--out writes the signed policy to a file', async () => {
    await twoMachines();
    await recordPolicy(entries(2));
    const file = join(root, 'cap.json');
    const r = await cli(a, ['admin', 'allow', 'laptop', '--max-entries', '700', '--out', file], async () => passphrase, { ask: yes });
    expect(r.code, r.err).toBe(0);
    expect(existsSync(file)).toBe(true);
  });

  it('500 puts the default back (field omitted, lowest version) when every list fits', async () => {
    await twoMachines();
    await recordPolicy(entries(150), 700);
    const r = await cli(a, ['admin', 'allow', 'laptop', '--max-entries', '500'], async () => passphrase, { ask: yes });
    expect(r.code, r.err).toBe(0);
    const body = (policyDocs()[0] as PolicyDoc).body.payload.body;
    expect(body.v).toBe(1);
    expect('maxEntriesPerList' in body).toBe(false);
  });

  it('the same value signs nothing and says so', async () => {
    await twoMachines();
    await recordPolicy(entries(3), 800);
    const r = await cli(a, ['admin', 'allow', 'laptop', '--max-entries', '800'], async () => passphrase, { ask: onlyTheBase });
    expect(r.code, r.err).toBe(0);
    expect(r.out + r.err).toMatch(/already 800: nothing to sign/);
    expect(policyDocs()).toHaveLength(0);
  });

  it('a value outside 501 to 1000 is a usage error that names the rule, before anything is read', async () => {
    await twoMachines();
    for (const [value, rule] of [['100', /not above the default/], ['1001', /at most 1000/], ['abc', /whole number from 501 to 1000/], ['2.5', /whole number from 501 to 1000/]] as const) {
      const r = await cli(a, ['admin', 'allow', 'laptop', '--max-entries', value]);
      expect(r.code, value).toBe(2);
      expect(r.err, value).toMatch(rule);
      expect(r.err, value).toMatch(/Fix: machine admin allow laptop --max-entries 800/);
    }
    expect(policyDocs()).toHaveLength(0);
  });

  it('a cap below the longest list is refused with the removal route; nothing is signed', async () => {
    await twoMachines();
    await recordPolicy(entries(550), 900);
    const r = await cli(a, ['admin', 'allow', 'laptop', '--max-entries', '500'], async () => passphrase, { ask: yes });
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/defaults holds 550 entries.*remove at least 50.*--remove --index.*Nothing was signed/s);
    expect(policyDocs()).toHaveLength(0);
  });

  it('cannot be combined with a command, --list, --remove, --renew, --prune-expired or a lifetime, and belongs to admin allow only', async () => {
    await twoMachines();
    for (const extra of [['--remove'], ['--list'], ['--renew'], ['--prune-expired'], ['--times', '2'], ['--', 'uptime']]) {
      const r = await cli(a, ['admin', 'allow', 'laptop', '--max-entries', '700', ...extra]);
      expect(r.code, extra.join(' ')).toBe(2);
      expect(r.err, extra.join(' ')).toMatch(/--max-entries/);
    }
    const stray = await cli(a, ['status', '--max-entries', '700']);
    expect(stray.code).toBe(2);
    expect(stray.err).toMatch(/--max-entries only applies to `machine admin allow`/);
  });

  it('is documented in the help of admin allow (the lines about it fit 120 columns)', async () => {
    const r = await cli(a, ['admin', 'allow', '--help']);
    expect(r.out).toMatch(/--max-entries <n>/);
    expect(r.out).toMatch(/--index <n>,<n>/);
    for (const line of r.out.split('\n').filter((l) => !/^machine admin allow <machine>/.test(l) && (/max-entries/.test(l) || /--index <n>,<n>/.test(l)))) expect(line.length, line).toBeLessThanOrEqual(120);
  });
});


describe('machine admin allow <machine> --remove --index 176,175,31 (one signature)', () => {
  it('removes every listed entry in ONE signed policy, keeps the others in order and the cap', async () => {
    await twoMachines();
    await recordPolicy(entries(550), 700);
    const asked: string[] = [];
    const r = await cli(a, ['admin', 'allow', 'laptop', '--remove', '--index', '176,175,31'], async () => passphrase, { ask: async (l) => (asked.push(l), 'y') });
    expect(r.code, r.err).toBe(0);
    const docs = policyDocs();
    expect(docs).toHaveLength(1);
    const body = (docs[0] as PolicyDoc).body.payload.body;
    expect(body).toMatchObject({ v: 7, maxEntriesPerList: 700, version: 8 });
    expect(body.defaults).toHaveLength(547);
    expect(body.defaults.map((e) => e.command)).not.toContain('echo e176');
    expect(body.defaults.map((e) => e.command)).not.toContain('echo e175');
    expect(body.defaults.map((e) => e.command)).not.toContain('echo e31');
    expect(body.defaults[0]?.command).toBe('echo e1');
    expect(r.out).toMatch(/^- .*echo e31/m);
    expect(r.out).toMatch(/^- .*echo e175/m);
    expect(r.out).toMatch(/^- .*echo e176/m);
    expect(asked.filter((l) => /Remove this on "laptop": sign policy version 8/.test(l))).toHaveLength(1);
  });

  it('a single number still works as before', async () => {
    await twoMachines();
    await recordPolicy(entries(5));
    const r = await cli(a, ['admin', 'allow', 'laptop', '--remove', '--index', '2'], async () => passphrase, { ask: yes });
    expect(r.code, r.err).toBe(0);
    expect((policyDocs()[0] as PolicyDoc).body.payload.body.defaults.map((e) => e.command)).toEqual(['echo e1', 'echo e3', 'echo e4', 'echo e5']);
  });

  it('refuses a duplicate, a non-number and an empty item with the list command; nothing is read or signed', async () => {
    await twoMachines();
    for (const [value, rule] of [['2,2', /names #2 twice/], ['2,x', /got "2,x"/], ['2,,3', /got "2,,3"/], ['0,3', /got "0,3"/], ['1001', /from 1 to 1000/]] as const) {
      const r = await cli(a, ['admin', 'allow', 'laptop', '--remove', '--index', value]);
      expect(r.code, value).toBe(2);
      expect(r.err, value).toMatch(rule);
      expect(r.err, value).toMatch(/Fix: machine (allowed laptop|admin allow laptop --list)/);
    }
    expect(policyDocs()).toHaveLength(0);
  });

  it('an entry number past the end of the list fails with the numbers, the size of the list and the list command; nothing is signed', async () => {
    await twoMachines();
    await recordPolicy(entries(5));
    const r = await cli(a, ['admin', 'allow', 'laptop', '--remove', '--index', '2,9,12'], async () => passphrase, { ask: onlyTheBase });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/there is no entry number 9, 12 in the list of "laptop" \(it holds 5 entries\).*nothing was signed.*machine admin allow laptop --list/s);
    expect(policyDocs()).toHaveLength(0);
  });

  it('--index with a command is still refused', async () => {
    await twoMachines();
    const r = await cli(a, ['admin', 'allow', 'laptop', '--remove', '--index', '1,2', '--', 'uptime']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/--index replaces the command/);
  });
});

describe('the cap error of an allow is actionable', () => {
  it('names N and M, the setting command and the removal route, and keeps "Nothing was signed"', async () => {
    await twoMachines();
    await recordPolicy(entries(500));
    const r = await cli(a, ['admin', 'allow', 'laptop', '--shell', SHELL, '--', 'echo', 'one-more'], async () => passphrase, { ask: yes });
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/the list would hold 501 entries and a policy list holds at most 500/);
    expect(r.err).toContain('machine admin allow laptop --max-entries <n>');
    expect(r.err).toContain('machine admin allow laptop --remove --index <n>,<n>');
    expect(r.err).toContain('Nothing was signed');
    expect(policyDocs()).toHaveLength(0);
  });
});
