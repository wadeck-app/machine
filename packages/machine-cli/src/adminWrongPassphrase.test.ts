import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CliLog } from './cliLog.js';
import { cliRaw, provision } from './testing.js';

// A wrong admin passphrase never ends a command at the first typo, and after the third the end is a clean [fail] with the fix and the log. Machines are files in a temp folder: no relay, no daemon.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';

let root: string;
let a: string;
let pass: string;
let logPath: string;
let log: CliLog;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-wrongpass-'));
  a = join(root, 'a');
  const b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
  pass = await provision(root, a, b, [{ shell: SHELL, command: 'echo listed' }]);
  logPath = join(root, 'logs', 'fake.ndjson');
  log = { output: () => undefined, detail: () => undefined, path: logPath, finish: () => undefined };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('wrong admin passphrase', () => {
  it('three wrong ones: two retry lines, then [fail] cause + Fix + Details, exit 1, nothing recorded', async () => {
    const prompts: string[] = [];
    const r = await cliRaw(a, ['admin', 'allow', 'laptop', '--shell', SHELL, '--', 'echo hi'], async (l) => (prompts.push(l), 'not the passphrase'), { ask: async () => 'y', log });
    expect(r.code).toBe(1);
    expect(prompts).toHaveLength(3);
    expect(r.out).toContain('Wrong passphrase, try again (2 left)\nWrong passphrase, try again (1 left)\n');
    expect(r.err).toContain(`[fail] wrong passphrase: nothing was signed or sent\nFix: run the command again and type the right passphrase\nDetails: ${logPath}\n`);
    expect(r.err).not.toContain('admin.key.json');
  });

  it('the second try is the right one: the command goes on', async () => {
    const typed = ['not the passphrase', pass];
    const r = await cliRaw(a, ['admin', 'allow', 'laptop', '--shell', SHELL, '--', 'echo hi'], async () => typed.shift() as string, { ask: async () => 'y', log });
    expect(r.out).toContain('Wrong passphrase, try again (2 left)\n');
    expect(r.out).toContain('Signing...');
    expect(r.err).not.toContain('[fail]');
  });
});
