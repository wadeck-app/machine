import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CliLog } from './cliLog.js';
import { readMachine } from './identity.js';
import { cliRaw, ok, provision } from './testing.js';

// The facts of a distribution (per-address causes, counts) must reach the command log whatever the command: every call path of formatDistribution that runs in the CLI
// is driven here with a fake CliLog (no daemon, no port, no relay: a target is simply not reachable, so it is "offline"). They are NOT on stdout without --verbose.

const NO_INBOX =
  'no relay inbox is available (no relay is configured, or this machine has no admin relay token: `machine admin login`) and the machines above could not be reached directly, and no other machine took the document, so only this machine keeps a copy (see the "held" lines for the machines another machine holds it for)';
const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const yes = async () => 'y';

let root: string;
let a: string;
let b: string;
let c: string;
let pass: string;
let details: string[];
let log: CliLog;

/** A third machine ("server") that the admin machine trusts, so that revoking or renaming "laptop" still has somebody to tell. */
async function addServer(): Promise<void> {
  const prompt = async () => pass;
  await ok(c, ['init', '--name', 'server']);
  await ok(c, ['peer', 'info', '--out', join(root, 'c-info.json')]);
  await ok(a, ['admin', 'register', join(root, 'c-info.json'), '--out', join(root, 'for-a-c.json')], prompt);
  await ok(a, ['peer', 'import', join(root, 'for-a-c.json')]);
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-detail-'));
  a = join(root, 'a');
  b = join(root, 'b');
  c = join(root, 'c');
  pass = await provision(root, a, b, [{ shell: SHELL, command: 'echo listed' }]);
  details = [];
  log = { output: () => undefined, detail: (t) => void details.push(t), path: join(root, 'logs', 'fake.ndjson'), finish: () => undefined };
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const run = (args: string[]) => cliRaw(a, args, async () => pass, { ask: yes, log });
const draft = (): string => {
  const file = join(root, 'draft.json');
  writeFileSync(file, JSON.stringify({ v: 1, target: readMachine(b).uuid, version: 2, baseVersion: 1, defaults: [{ shell: SHELL, command: 'echo listed' }], peers: {} }));
  return file;
};

/** The detail reached the log, exactly: the cause of the offline machine (once per document kind), then the explanation of the missing relay inbox. */
function expectDetailInLogOnly(name: string, r: { out: string; err: string }): void {
  // The audit fact of a signed policy (MACH-149) is logged after the distribution: it is its own line, not part of the distribution order checked here.
  const dist = details.filter((l) => !l.startsWith('Policy v'));
  expect(dist.length).toBeGreaterThanOrEqual(2);
  expect(dist.at(-1)).toBe(NO_INBOX);
  // The command may log its own facts too (version, shell, size: B3); what starts with the machine name is the distribution and says why it was not reached.
  for (const line of dist.slice(0, -1).filter((l) => l.startsWith(`${name}: `))) expect(line).toMatch(new RegExp(`^${name}: address lookup failed for ${name}: no address known for`));
  expect(dist.slice(0, -1).filter((l) => l.startsWith(`${name}: `)).length).toBeGreaterThanOrEqual(1);
  for (const line of details) expect(r.out + r.err).not.toContain(line);
  expect(r.out + r.err).not.toContain('[detail]');
}

describe('formatted.detail reaches the command log, not stdout (one test per call path)', () => {
  it('admin sign-policy (cliNetwork)', async () => {
    const r = await run(['admin', 'sign-policy', draft(), '--out', join(root, 'signed.json')]);
    expect(r.code, r.err).toBe(0);
    expectDetailInLogOnly('laptop', r);
    // The signed-policy audit fact (MACH-149) reaches the log too.
    expect(details.some((l) => l.startsWith('Policy v2 signed from the cli for laptop'))).toBe(true);
  });

  it('admin distribute --policy (adminDistribute, policy)', async () => {
    const signed = join(root, 'signed.json');
    expect((await run(['admin', 'sign-policy', draft(), '--no-distribute', '--out', signed])).code).toBe(0);
    details.length = 0;
    const r = await run(['admin', 'distribute', '--policy', signed]);
    expect(r.code, r.err).toBe(0);
    expectDetailInLogOnly('laptop', r);
  });

  it('admin distribute <machine> (adminDistribute, approval)', async () => {
    await addServer();
    const r = await run(['admin', 'distribute', 'laptop']);
    expect(r.code, r.err).toBe(0);
    expect(details.some((d) => /^(laptop|server): \S/.test(d))).toBe(true);
    expect(details).toContain(NO_INBOX);
    expect(r.out + r.err).not.toContain('no relay inbox is available');
    expect(r.out + r.err).not.toContain('[detail]');
  });

  it('admin allow (adminAllow)', async () => {
    const r = await run(['admin', 'allow', 'laptop', '--shell', SHELL, '--out', join(root, 'p.json'), '--', 'echo hi']);
    expect(r.code, r.err).toBe(0);
    expectDetailInLogOnly('laptop', r);
  });

  it('admin block (adminBlock)', async () => {
    const r = await run(['admin', 'block', 'laptop', '--shell', SHELL, '--out', join(root, 'p.json'), '--', 'echo bad']);
    expect(r.code, r.err).toBe(0);
    expectDetailInLogOnly('laptop', r);
  });

  it('admin cmd-alias (adminCmdAlias)', async () => {
    const r = await run(['admin', 'cmd-alias', 'set', 'laptop', 'say', 'echo hello', '--out', join(root, 'p.json')]);
    expect(r.code, r.err).toBe(0);
    expectDetailInLogOnly('laptop', r);
  });

  it('admin revoke (adminRevoke)', async () => {
    await addServer();
    const r = await run(['admin', 'revoke', 'laptop']);
    expect(r.code, r.err).toBe(0);
    expectDetailInLogOnly('server', r);
  });

  it('admin rename (adminRename)', async () => {
    const r = await run(['admin', 'rename', 'laptop', 'box']);
    expect(r.code, r.err).toBe(0);
    expectDetailInLogOnly('box', r);
  });

  it('admin alias set (adminAlias)', async () => {
    const r = await run(['admin', 'alias', 'set', 'home', 'laptop']);
    expect(r.code, r.err).toBe(0);
    expectDetailInLogOnly('laptop', r);
  });

  it('admin notify-to (adminNotifyTo)', async () => {
    const r = await run(['admin', 'notify-to', 'laptop']);
    expect(r.code, r.err).toBe(0);
    expectDetailInLogOnly('laptop', r);
  });
});

describe('--verbose', () => {
  it('shows the same detail lines on stderr as `[detail] ...`, and still writes them to the log', async () => {
    const r = await run(['admin', 'allow', 'laptop', '--shell', SHELL, '--out', join(root, 'p.json'), '--verbose', '--', 'echo hi']);
    expect(r.code, r.err).toBe(0);
    expect(details.length).toBeGreaterThanOrEqual(2);
    expect(r.err).toContain(`[detail] ${details[0] as string}\n`);
    expect(r.err).toContain(`[detail] ${NO_INBOX}\n`);
    expect(r.out).not.toContain('[detail]');
  });
});
