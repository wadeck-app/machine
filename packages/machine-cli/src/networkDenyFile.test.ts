import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decryptAdminKey, POLICY_DOMAIN, signDocument, type Json } from '@wadeck-app/machine-core';
import { adminKeyFile } from './admin.js';
import { readMachine } from './identity.js';
import { loadNetwork } from './network.js';
import { allowContext } from './policyWeb.js';
import { policyFingerprint } from './policyMode.js';
import { cli, ok, provision } from './testing.js';

// Deny list, stage 2, Q1 (deny-list.md, threat question (a), a3 and a4): a policy with blocks is stored under ANOTHER file name and `policy.json` is removed, so a
// rolled-back build (it reads only `policy.json` and ignores `deny`) finds no policy and refuses everything instead of running without the blocks.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const now = () => Math.floor(Date.now() / 1000);

let root: string;
let a: string;
let b: string;
let pass: string;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-deny-file-'));
  a = join(root, 'a');
  b = join(root, 'b');
  pass = await provision(root, a, b, [{ shell: SHELL, command: 'echo listed' }]);
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Signs a draft with the admin key and installs it on laptop. */
async function installDraft(name: string, version: number, extra: Record<string, unknown>): Promise<void> {
  const draft = join(root, `${name}-draft.json`);
  const signed = join(root, `${name}-signed.json`);
  const hasDeny = Array.isArray(extra.deny);
  writeFileSync(draft, JSON.stringify({ v: hasDeny ? 4 : 1, target: readMachine(b).uuid, version, baseVersion: version - 1, defaults: [{ shell: SHELL, command: 'echo listed' }], peers: {}, ...extra }));
  await ok(a, ['admin', 'sign-policy', '--no-distribute', draft, '--out', signed], async () => pass);
  await ok(b, ['policy', 'install', signed]);
}

const DENY = [{ shell: SHELL, command: 'echo blocked', reason: 'no' }];
const file = (name: string): string => join(b, name);

describe('a policy with blocks is stored under another name (Q1, a3)', () => {
  it('a deny-bearing install writes policy-deny.json and REMOVES policy.json: a build that reads only policy.json finds no policy', async () => {
    expect(existsSync(file('policy.json'))).toBe(true);
    await installDraft('v2', 2, { deny: DENY });
    expect(existsSync(file('policy-deny.json'))).toBe(true);
    expect(existsSync(file('policy.json'))).toBe(false);
    const network = loadNetwork(b, now());
    expect(network.policy?.version).toBe(2);
    expect(network.policy?.deny).toEqual(DENY);
    expect(network.problems).toEqual([]);
  });

  it('the next policy without blocks goes back to policy.json and removes policy-deny.json (an old build reads it again, there is nothing to ignore)', async () => {
    await installDraft('v2', 2, { deny: DENY });
    await installDraft('v3', 3, {});
    expect(existsSync(file('policy.json'))).toBe(true);
    expect(existsSync(file('policy-deny.json'))).toBe(false);
    const network = loadNetwork(b, now());
    expect(network.policy?.version).toBe(3);
    expect(network.policy?.deny).toBeUndefined();
  });

  it('a policy with blocks over a policy with blocks replaces policy-deny.json in place', async () => {
    await installDraft('v2', 2, { deny: DENY });
    await installDraft('v3', 3, { deny: [...DENY, { shell: SHELL, command: 'echo other' }] });
    expect(existsSync(file('policy.json'))).toBe(false);
    expect(loadNetwork(b, now()).policy?.deny).toHaveLength(2);
  });

  it('the fingerprint that makes the daemon reload its network changes when the file appears and when it goes', async () => {
    const before = policyFingerprint(b);
    await installDraft('v2', 2, { deny: DENY });
    const withDeny = policyFingerprint(b);
    expect(withDeny).not.toBe(before);
    await installDraft('v3', 3, {});
    expect(policyFingerprint(b)).not.toBe(withDeny);
  });

  it('both files present (an interrupted install): the one with the higher version wins, whichever it is', async () => {
    copyFileSync(file('policy.json'), join(root, 'old-v1.json'));
    await installDraft('v2', 2, { deny: DENY });
    // v1 comes back next to the v2 deny file: the blocks stay in force.
    copyFileSync(join(root, 'old-v1.json'), file('policy.json'));
    expect(loadNetwork(b, now()).policy?.version).toBe(2);
    expect(loadNetwork(b, now()).policy?.deny).toEqual(DENY);
    // v3 without blocks, and the stale v2 deny file comes back: v3 wins.
    copyFileSync(file('policy-deny.json'), join(root, 'old-v2-deny.json'));
    await installDraft('v3', 3, {});
    copyFileSync(join(root, 'old-v2-deny.json'), file('policy-deny.json'));
    const network = loadNetwork(b, now());
    expect(network.policy?.version).toBe(3);
    expect(network.policy?.deny).toBeUndefined();
  });
});

describe('loadPolicy reads strictly (a4): a damaged or too-new body is a problem line and an EMPTY policy', () => {
  async function signRaw(body: Record<string, unknown>): Promise<string> {
    const envelope = JSON.parse(readFileSync(adminKeyFile(a), 'utf8')) as Parameters<typeof decryptAdminKey>[0];
    const pair = decryptAdminKey(envelope, pass, 'admin key file');
    const pin = JSON.parse(readFileSync(join(b, 'admin.json'), 'utf8')) as { adminKeyId: string };
    const full = { v: 1, target: readMachine(b).uuid, version: 9, baseVersion: 1, adminKeyId: pin.adminKeyId, issuedAt: now(), notBefore: now() - 10, notAfter: now() + 1000, defaults: [], peers: {}, ...body };
    // Signed without the writer's checks (signPolicy asserts the body): a document a newer or hostile admin build could produce.
    return `${JSON.stringify({ body: full, signature: signDocument(POLICY_DOMAIN, full as unknown as Json, pair.privateKeyPkcs8) }, null, 2)}\n`;
  }

  it('a validly signed body with an unknown field gives a problem naming the field and the file, and no policy at all', async () => {
    writeFileSync(file('policy.json'), await signRaw({ surprise: 1 }));
    const network = loadNetwork(b, now());
    expect(network.policy).toBeUndefined();
    expect(network.problems.join('\n')).toMatch(/policy\.json/);
    expect(network.problems.join('\n')).toMatch(/unknown field "surprise"/);
    expect(network.problems.join('\n')).toMatch(/every command is refused/);
  });

  it('a damaged policy-deny.json does NOT fall back to a stale policy.json: nothing is allowed, the problem names the file', async () => {
    await installDraft('v2', 2, { deny: DENY });
    copyFileSync(file('policy-deny.json'), join(root, 'keep.json'));
    await installDraft('v3', 3, {});
    // policy.json (v3) is valid; the deny file comes back damaged.
    writeFileSync(file('policy-deny.json'), JSON.stringify({ body: { v: 1 }, signature: 'not-a-signature' }));
    const network = loadNetwork(b, now());
    expect(network.policy).toBeUndefined();
    expect(network.problems.join('\n')).toMatch(/policy-deny\.json/);
  });

  it('a deny field in a body of version 1 is refused with the fix (deny needs version 4)', async () => {
    writeFileSync(file('policy-deny.json'), await signRaw({ deny: DENY }));
    const network = loadNetwork(b, now());
    expect(network.policy).toBeUndefined();
    expect(network.problems.join('\n')).toMatch(/policy-deny\.json.*deny needs body version 4/);
  });
});

describe('the other readers of the installed policy see the deny file too (a base without the blocks would drop them at the next edit: DL-10)', () => {
  it('the Allow of the page on THIS machine starts from the installed policy WITH its blocks', async () => {
    const draft = join(root, 'self-draft.json');
    const signed = join(root, 'self-signed.json');
    writeFileSync(draft, JSON.stringify({ v: 4, target: readMachine(a).uuid, version: 1, baseVersion: 0, defaults: [{ shell: SHELL, command: 'echo listed' }], peers: {}, deny: DENY }));
    await ok(a, ['admin', 'sign-policy', '--no-distribute', draft, '--out', signed], async () => pass);
    await ok(a, ['policy', 'install', signed]);
    expect(existsSync(join(a, 'policy-deny.json'))).toBe(true);
    const context = allowContext(a, { machine: 'desktop' }, now());
    if (!context.ok) {
      throw new Error(context.message);
    }
    expect(context.current?.body.version).toBe(1);
    expect(context.current?.body.deny).toEqual(DENY);
  });
});

describe('the Q1 contract is visible to the person (a status line is not enough: the install says it)', () => {
  it('policy install of a deny-bearing document says that a rolled-back build will refuse everything', async () => {
    const draft = join(root, 'd.json');
    const signed = join(root, 's.json');
    writeFileSync(draft, JSON.stringify({ v: 4, target: readMachine(b).uuid, version: 2, baseVersion: 1, defaults: [], peers: {}, deny: DENY }));
    await ok(a, ['admin', 'sign-policy', '--no-distribute', draft, '--out', signed], async () => pass);
    const r = await cli(b, ['policy', 'install', signed]);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/1 block/);
    expect(r.out).toMatch(/policy-deny\.json/);
    expect(r.out).toMatch(/rolled back|rollback/);
  });
});
