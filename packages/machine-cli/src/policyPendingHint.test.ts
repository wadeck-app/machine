import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli } from './cli.js';
import { initMachine } from './identity.js';
import { FileAuditLog } from './stores.js';
import { groupHelpText } from './cliHelp.js';

// MACH-198: a user who knows nothing of the CLI goes from `machine`, `machine status` or `machine policy` to the list of what waits, in one hop.

const PEER = '11111111-1111-4111-8111-111111111111';
const NOW = new Date(2026, 10, 20, 22, 0, 0);
const at = (offsetSeconds: number) => new Date(NOW.getTime() + offsetSeconds * 1000).toISOString();

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-cli-pendinghint-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function run(...args: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await runCli([...args, '--config-dir', dir], { stdout: (t) => (out += t), stderr: (t) => (err += t), now: () => NOW });
  return { code, out, err };
}

function seedRefused(): void {
  initMachine(dir, 'target');
  const log = new FileAuditLog(join(dir, 'audit.log'));
  log.write({ ts: at(-300), event: 'refused', source: PEER, reason: 'not-listed', id: 'i1', shell: 'sh', command: 'df -h' });
}

describe('machine policy: the help names the pending list', () => {
  it('the top of the group says where the waiting requests are', () => {
    expect(groupHelpText('policy')).toMatch(/waiting for your approval.*machine requests --full/s);
  });
  it('the allow entry says it too', async () => {
    const r = await run('policy', 'allow', '--help');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/waiting for your approval.*machine requests --full/s);
  });
  it('machine policy --help prints it', async () => {
    const r = await run('policy', '--help');
    expect(r.code).toBe(0);
    expect(r.out).toContain('machine requests --full');
  });
});

describe('machine policy allow without a command', () => {
  it('shows the pending requests (same data as machine requests) and the next step', async () => {
    seedRefused();
    const r = await run('policy', 'allow');
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('df -h');
    expect(r.out).toContain('machine policy allow --shell <shell> -- <command>');
    expect(r.out).toContain('machine requests --full');
  });
  it('with nothing waiting it says so and still shows the way to allow a command', async () => {
    initMachine(dir, 'target');
    const r = await run('policy', 'allow');
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('machine policy allow --shell <shell> -- <command>');
  });
  it('--list and a command keep their meaning', async () => {
    seedRefused();
    const r = await run('policy', 'allow', '--list', 'x');
    expect(r.code).toBe(2);
  });
});

describe('machine status: the waiting requests', () => {
  it('names the count and the command when something was refused', async () => {
    seedRefused();
    const r = await run('status');
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/1 request waiting: machine requests --full/);
  });
  it('says nothing when nothing waits', async () => {
    initMachine(dir, 'target');
    const r = await run('status');
    expect(r.out).not.toContain('waiting: machine requests');
  });
});
