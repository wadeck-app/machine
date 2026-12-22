import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findInstallable, type Installable } from '@wadeck-app/machine-core';
import { fakeInstall, type FakeInstallOptions } from './installTesting.js';
import { cli } from './testing.js';

// `machine install` (B5): the consent screen stays long on purpose; what is said twice is said once, the list is short, a failure is cause + Fix + Details. A fake machine: no sudo, no /etc, no terminal.

let root: string;
let dir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'machine-installtext-'));
  dir = join(root, 'cfg');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const suspend = findInstallable('suspend') as Installable;
const run = (args: string[], o: FakeInstallOptions = {}) => cli(dir, ['install', ...args], undefined, { install: fakeInstall(o).env });
const count = (text: string, part: string): number => text.split(part).length - 1;
const lines = (text: string): number => text.split('\n').length - 1;

describe('machine install (list)', () => {
  it('a short header, one line for the next step, a 5 line usage', async () => {
    const r = await run([]);
    expect(r.code).toBe(0);
    expect(r.out.startsWith('machine install: what can be set up on this machine (local only)\n\nsuspend  not installed\n  lets `machine run` suspend this box (one sudoers rule); wake: `machine wake`\n  Next: machine install suspend\nidle-suspend  not installed\n')).toBe(true);
    expect(r.out.endsWith(
      '\nUsage: machine install <id> [--check | --dry-run | --refresh | --remove] [--json]\n' +
        '  no flag: print the plan, run it with sudo (your password confirms)\n' +
        '  --check: the state (exit 0 only when up to date)   --dry-run: the plan only\n' +
        '  --refresh: write the plan again   --remove: remove exactly what was installed\n' +
        'More: machine install --help (every flag)\n',
    )).toBe(true);
    expect(r.out).not.toMatch(/^ {2}Next:$/m);
    expect(lines(r.out)).toBeLessThanOrEqual(21);
  });
});

describe('machine install <id>: the consent screen says each thing once', () => {
  it('the sudo password is explained once, the consequence is not repeated after the install, the document keeps it', async () => {
    const r = await run(['suspend']);
    expect(r.code, r.err).toBe(0);
    expect(count(r.out, 'sudo asks YOUR password')).toBe(1);
    expect(r.out).toContain('\ncommands that will run:\n  1. ');
    expect(r.out).toContain('\n\nsudo asks YOUR password in this terminal (machine never sees it): that is the confirmation. Ctrl-C now stops before any step.\n');
    expect(r.out).not.toContain('  Next:\n    sudo asks YOUR password');
    expect(count(r.out, suspend.consequence)).toBe(1);
    expect(r.out).not.toContain(`[warn] ${suspend.consequence}`);
  });

  it('--json keeps the consequence in nextSteps (the document is unchanged)', async () => {
    const r = await run(['suspend', '--json']);
    expect(JSON.parse(r.out).nextSteps).toContain(`[warn] ${suspend.consequence}`);
  });

  it('--dry-run changes nothing and does not talk of a password prompt it will not cause', async () => {
    const r = await run(['suspend', '--dry-run']);
    expect(r.out).toContain('\ncommands that will run:\n');
    expect(count(r.out, 'sudo asks YOUR password')).toBe(0);
  });

  it('--remove: one confirmation line', async () => {
    const shipped = suspend.plan({ platform: 'linux', userName: 'alice', systemctlPath: '/usr/bin/systemctl', sudoPath: '/usr/bin/sudo' });
    const r = await run(['suspend', '--remove'], { userFiles: { '/usr/local/bin/machine-suspend': (shipped.files[0] as { content: string }).content }, rootFiles: { '/etc/sudoers.d/machine-suspend': (shipped.files[1] as { content: string }).content } });
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('\nthis deletes the files listed above. sudo asks YOUR password in this terminal (machine never sees it): that is the confirmation. Ctrl-C now stops before any step.\n');
    expect(count(r.out, 'sudo asks YOUR password')).toBe(1);
  });
});

describe('machine install <id>: failures are cause + Fix + Details', () => {
  it('a failing step: the cause with its command and state, the fix on its own line, the log', async () => {
    const r = await run(['suspend'], { visudoFails: 'visudo: syntax error near line 3' });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/^\[fail\] step failed: validate the sudoers rule[\s\S]*syntax error near line 3[\s\S]*\n {2}state: nothing was installed\.\nFix: .+\nDetails: .+\n$/);
    expect(r.err).not.toContain('\n  fix: ');
  });

  it('no terminal: the cause, then the fix', async () => {
    const r = await run(['suspend'], { tty: false });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/^\[fail\] `machine install suspend` needs an interactive terminal: .*Nothing was changed\nFix: run it in a terminal on this machine \(over SSH: ssh -t <machine>\); `--dry-run` and `--check` need no terminal\nDetails: .+\n$/);
  });
});
