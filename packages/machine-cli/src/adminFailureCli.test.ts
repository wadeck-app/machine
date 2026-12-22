import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyAuditChain } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cli, provision } from './testing.js';

// `machine admin allow` and its siblings leave ONE audit line when they FAIL (decision 125): the refusal happens in the CLI, before any daemon route, so without this line
// nothing tells which command, which machine, when. The audit log is the daemon's: no daemon runs here, so the CLI appends to audit.log in-process.

let root: string;
let a: string;
let b: string;
let passphrase: string;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-adminfail-cli-'));
  a = join(root, 'a');
  b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
  passphrase = await provision(root, a, b, [{ shell: 'sh', command: 'uptime' }]);
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const auditEntries = (): Array<Record<string, unknown>> => {
  const lines = readFileSync(join(a, 'audit.log'), 'utf8').trim().split('\n');
  expect(verifyAuditChain(lines).ok).toBe(true);
  return lines.map((l) => (JSON.parse(l) as { entry: Record<string, unknown> }).entry);
};
const noPrompt = async (): Promise<string> => {
  throw new Error('the passphrase must not be asked when the text is refused');
};

describe('a failed `machine admin allow` is audited on the machine where the admin acts', () => {
  it('records the command, the machine, the stage and the full message of a text the policy cannot hold, and says so on stderr', async () => {
    const r = await cli(a, ['admin', 'allow', 'laptop', '--shell', 'sh', '--', 'git <name>'], noPrompt);
    expect(r.code).not.toBe(0);
    const [entry] = auditEntries();
    expect(entry).toMatchObject({ event: 'admin-action-failed', action: 'allow', via: 'cli', shell: 'sh', command: 'git <name>', targetName: 'laptop' });
    expect(entry?.['reported']).toBeUndefined();
    expect(String(entry?.['message'])).toBe(r.err.match(/\[fail\] (.*)/)?.[1]);
    expect(r.err).toMatch(/recorded in the audit log/);
  });

  it('records a machine that does not exist by the name that was typed, with the unresolved-reference reason', async () => {
    const r = await cli(a, ['admin', 'allow', 'nosuch', '--shell', 'sh', '--', 'ls'], noPrompt);
    expect(r.code).not.toBe(0);
    expect(auditEntries()[0]).toMatchObject({ action: 'allow', via: 'cli', targetName: 'nosuch', command: 'ls' });
  });

  it('records a revoke of a machine that does not exist', async () => {
    const r = await cli(a, ['admin', 'revoke', 'nosuch'], async () => passphrase);
    expect(r.code).not.toBe(0);
    expect(auditEntries()[0]).toMatchObject({ action: 'revoke', via: 'cli', targetName: 'nosuch' });
    expect(auditEntries()[0]?.['command']).toBeUndefined();
  });

  it('records a wrong passphrase at the stage sign, and the passphrase is nowhere in the log', async () => {
    const r = await cli(a, ['admin', 'allow', 'laptop', '--shell', 'sh', '--out', join(root, 'p.json'), '--', 'df -h'], async () => 'a wrong passphrase that is long enough', { ask: async () => 'y' });
    expect(r.code).not.toBe(0);
    const entry = auditEntries()[0];
    expect(entry).toMatchObject({ action: 'allow', stage: 'sign' });
    expect(readFileSync(join(a, 'audit.log'), 'utf8')).not.toContain('a wrong passphrase');
  });

  it('does not record a usage error (nothing was derived, signed or sent) nor a read-only --list', async () => {
    expect((await cli(a, ['admin', 'allow'], noPrompt)).code).not.toBe(0);
    expect((await cli(a, ['admin', 'allow', 'laptop', '--list'], noPrompt)).code).toBe(0);
    expect(() => readFileSync(join(a, 'audit.log'))).toThrow();
  });

  it('does not record a success as a failure: it leaves ONE admin-policy-signed line (MACH-149), counts only, and no admin-action-failed', async () => {
    const out = join(root, 'p.json');
    const r = await cli(a, ['admin', 'allow', 'laptop', '--shell', 'sh', '--out', out, '--', 'df -h'], async () => passphrase, { ask: async () => 'y' });
    expect(r.code, r.err).toBe(0);
    const log = readFileSync(join(a, 'audit.log'), 'utf8');
    expect(log).not.toContain('admin-action-failed');
    expect(log.match(/admin-policy-signed/g)).toHaveLength(1);
    expect(log).toContain('"via":"cli"');
    expect(log).toContain('"targetName":"laptop"');
    expect(log).not.toContain('df -h');
  });
});
