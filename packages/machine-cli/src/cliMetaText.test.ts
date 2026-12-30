import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli } from './cli.js';
import type { CliMetaDeps } from './cliMeta.js';

// `machine cli self-check | register | update | rollback`, text for text (B5). Every side effect is injected through io.cliMeta: nothing is installed, registered or updated.

const RELEASE = '2026.11.14-592-bbbbbbbb';
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-climetatext-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function run(args: string[], cliMeta: Partial<CliMetaDeps> = {}): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await runCli([...args, '--config-dir', dir], { stdout: (t) => (out += t), stderr: (t) => (err += t), cliMeta: { version: RELEASE, ...cliMeta } }, {});
  return { code, out, err };
}
const lines = (text: string): number => text.split('\n').length - 1;
const passing = (names: string[]) => ({ ok: true, checks: names.map((name) => ({ name, ok: true })) });
const SEVEN = ['version', 'node', 'config-dir', 'updater-bundle', 'app-module', 'app-core-module', 'daemon: not running'];

describe('machine cli self-check: exact text', () => {
  it('everything passes: ONE line (was one per check), the names go to the log', async () => {
    const r = await run(['cli', 'self-check', '--verbose'], { selfCheck: async () => passing(SEVEN) });
    expect(r.code).toBe(0);
    expect(r.out).toBe('[ok] 7 checks passed\n');
    expect(r.err).toBe(`[detail] self-check passed: ${SEVEN.join(', ')}\n`);
  });

  it('a failure: the count of what passed, then the failing line with its own fix; exit 1', async () => {
    const detail = 'X does not exist: this install cannot update itself. Reinstall with `npm install -g @wadeck-app/machine-cli@latest`';
    const r = await run(['cli', 'self-check'], { selfCheck: async () => ({ ok: false, checks: [{ name: 'version', ok: true }, { name: 'node', ok: true }, { name: 'updater-bundle', ok: false, detail }] }) });
    expect(r.code).toBe(1);
    expect(r.out).toBe(`[ok] 2 checks passed\n[fail] updater-bundle: ${detail}\n`);
    expect(lines(r.out)).toBeLessThanOrEqual(3);
  });

  it('a warning stays visible, with --quiet too; --quiet drops the count', async () => {
    const warned = { ok: true, checks: [{ name: 'version', ok: true }, { name: 'app-core-module', ok: true, warn: true, detail: 'registration never attempted. Run `machine cli register`' }] };
    const r = await run(['cli', 'self-check'], { selfCheck: async () => warned });
    expect(r.out).toBe('[ok] 1 check passed\n[warn] app-core-module: registration never attempted. Run `machine cli register`\n');
    const quiet = await run(['cli', 'self-check', '--quiet'], { selfCheck: async () => warned });
    expect(quiet.out).toBe('[warn] app-core-module: registration never attempted. Run `machine cli register`\n');
  });

  it('--json is the unchanged document', async () => {
    const result = passing(SEVEN);
    expect(JSON.parse((await run(['cli', 'self-check', '--json'], { selfCheck: async () => result })).out)).toEqual(result);
  });
});

describe('machine cli register: failures are cause + Fix + Details', () => {
  it('not installed: the cause, the one fix, the log', async () => {
    const detail = 'app-core is not installed (/x/.config/app-core does not exist)';
    const r = await run(['cli', 'register'], { register: async () => ({ outcome: 'not-installed', detail }) });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/^\[fail\] app-core is not installed \(\/x\/\.config\/app-core does not exist\), so the admin page cannot be offered\nFix: install app-core, then run `machine cli register`\nDetails: .+\n$/);
  });

  it('failed: the cause, the one fix, the log', async () => {
    const r = await run(['cli', 'register'], { register: async () => ({ outcome: 'failed', detail: 'app-core refused the module: manifest has no version.' }) });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/^\[fail\] registration with app-core failed: app-core refused the module: manifest has no version\nFix: fix the cause above, then run `machine cli register`\nDetails: .+\n$/);
    expect(r.out).toBe('');
  });
});

describe('machine cli update | rollback: failures are cause + Fix + Details', () => {
  const updater = (): string => {
    const path = join(dir, 'machine-updater.cjs');
    writeFileSync(path, '');
    return path;
  };

  it('no updater bundle: the cause, the fix', async () => {
    const r = await run(['cli', 'update'], { updaterPath: join(dir, 'missing.cjs'), runUpdater: async () => undefined });
    expect(r.code).toBe(1);
    expect(r.err.startsWith(`[fail] updater not found: ${join(dir, 'missing.cjs')}\nFix: this is not an installed release: run \`npm install -g @wadeck-app/machine-cli\`\nDetails: `)).toBe(true);
  });

  it('the updater throws: its message is the cause, the manual update the fix, the state file goes to the log', async () => {
    const r = await run(['cli', 'update', '--verbose'], {
      updaterPath: updater(),
      runUpdater: async () => {
        throw new Error('Updater exited with code 1');
      },
    });
    expect(r.code).toBe(1);
    expect(r.err).toContain('[fail] Updater exited with code 1\nFix: update by hand: `npm install -g @wadeck-app/machine-cli@latest` (`machine cli logs` says what failed)\nDetails: ');
    expect(r.err).toContain(`[detail] update state: ${join(dir, 'update-state.json')}\n`);
  });

  it('the updater reports an exit code: the same, with that exit code', async () => {
    const r = await run(['cli', 'update'], {
      updaterPath: updater(),
      runUpdater: async () => {
        process.exitCode = 3;
      },
    });
    process.exitCode = undefined;
    expect(r.code).toBe(3);
    expect(r.err).toContain('[fail] the updater exited with code 3 (its output is above)\nFix: update by hand: `npm install -g @wadeck-app/machine-cli@latest` (`machine cli logs` says what failed)\nDetails: ');
  });

  it('the warning before an update is one short line', async () => {
    const r = await run(['cli', 'update'], { updaterPath: updater(), runUpdater: async () => undefined });
    expect(r.err).toBe('[warn] the update restarts the daemon (startup job): a remote command still running is cut\n');
  });

  it('run by a peer: the warning says the restart waits, not that the run is cut (MACH-345)', async () => {
    let err = '';
    await runCli(['cli', 'update', '--config-dir', dir], { stdout: () => undefined, stderr: (t) => (err += t), cliMeta: { version: RELEASE, updaterPath: updater(), runUpdater: async () => undefined } }, { MACHINE_CALLER_ID: 'peer-uuid' });
    expect(err).toBe('[warn] run by a peer: the update restarts the daemon once the running remote commands have ended\n');
  });
});
