import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// The scripts of the verify-install, verify-update and packed-smoke jobs (publish.yml, packaging.md 3.8): the logic that can run
// without a registry. The jobs themselves run in CI only. The generic verification (install, update, rollback, block) is the shared
// one of @wadeck-app/shared-cli; only the machine hooks live here.
const repo = resolve(import.meta.dirname, '..', '..', '..', '..');
const scripts = resolve(import.meta.dirname, '..', '..', 'ci', 'scripts');
const posix = (p: string): string => p.replace(/\\/g, '/');

/** On a Windows machine `bash` can be the WSL launcher found before Git's bash: the scripts need Git's (cygpath, MSYS paths). */
function bashCommand(): string {
  if (process.platform !== 'win32') {
    return 'bash';
  }
  for (const root of [process.env['ProgramFiles'], process.env['ProgramW6432'], process.env['ProgramFiles(x86)']]) {
    if (root === undefined || root === '') {
      continue;
    }
    for (const rel of [['Git', 'bin', 'bash.exe'], ['Git', 'usr', 'bin', 'bash.exe']]) {
      const candidate = join(root, ...rel);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return 'bash';
}

let work: string;
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'machine-ciscripts-'));
});
afterEach(() => rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

describe('annotate-failure.mjs', () => {
  const run = (title: string, file: string) => spawnSync(process.execPath, [join(scripts, 'annotate-failure.mjs'), title, file], { encoding: 'utf8' });
  const log = (text: string): string => {
    const file = join(work, 'out.log');
    writeFileSync(file, text);
    return file;
  };

  it('prints one GitHub error annotation with the title and the end of the log, on one line, exit 0', () => {
    const r = run('tests', log('line one\nline two\n'));
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe('::error title=tests::line one%0Aline two');
  });

  it('escapes percent, carriage return and newline, and the colon and comma of the title', () => {
    expect(run('t', log('100% done\r\nnext\n')).stdout.trim()).toBe('::error title=t::100%25 done%0D%0Anext');
    expect(run('verify: install, linux', log('x\n')).stdout).toContain('::error title=verify%3A install%2C linux::x');
  });

  it('keeps the end of a long log and says it was truncated', () => {
    const out = run('t', log(Array.from({ length: 60 }, (_, i) => `${'x'.repeat(80)} end${i}`).join('\n'))).stdout.trim();
    expect(out.length).toBeLessThan(1700);
    expect(out).toContain('end59');
    expect(out).toContain('(truncated)');
  });

  it('annotates the FIRST failing lines (colored vitest output included) before the tail, when the failure is not at the end', () => {
    const body = [
      ' \u001b[41m\u001b[1m FAIL \u001b[22m\u001b[49m src/run.test.ts > real PowerShell > first',
      '\u001b[31m\u001b[1mAssertionError\u001b[22m: timed out after 30094 ms, exitCode null',
      ...Array.from({ length: 80 }, (_, i) => `later package passing ${i}`),
    ].join('\n');
    const out = run('tests', log(body)).stdout.trim();
    expect(out).toContain('first failing lines');
    expect(out).toContain('FAIL  src/run.test.ts > real PowerShell > first');
    expect(out).toContain('AssertionError: timed out after 30094 ms, exitCode null');
    expect(out).not.toContain('\u001b');
    expect(out).toContain('later package passing 79');
    expect(out).not.toContain('later package passing 5%0A');
  });

  it('says clearly when there is no log, or an empty one, and with no argument prints the usage (exit 2)', () => {
    expect(run('t', join(work, 'missing.log')).stdout).toContain('no log file');
    expect(run('t', log('')).stdout).toContain('the log is empty');
    const none = spawnSync(process.execPath, [join(scripts, 'annotate-failure.mjs')], { encoding: 'utf8' });
    expect(none.status).toBe(2);
    expect(none.stderr).toContain('usage: annotate-failure.mjs <title> <log file>');
  });
});

describe('smoke-packed.sh', () => {
  const run = (...args: string[]) => spawnSync(bashCommand(), [posix(join(scripts, 'smoke-packed.sh')), ...args], { encoding: 'utf8' });

  it('prints the usage without arguments', () => {
    const r = run();
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('usage: smoke-packed.sh <packages dir> <cli> <expected version>');
  });

  it('fails loudly, naming the folder, when the packed package is missing', () => {
    const r = run(posix(work), 'machine', '2026.11.14-003-cafebabe');
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/machine-cli-dist is missing/);
  });

  it('has nothing of the Go launcher and asserts the leftover platform package WARNING of the self-check', () => {
    expect(readFileSync(join(scripts, 'smoke-packed.sh'), 'utf8')).not.toMatch(/launcher|exec-bits|--omit=optional/i);
    // The release 1 self-check: a leftover platform package is a warning, a clean install says nothing about it.
    expect(readFileSync(join(scripts, 'smoke-packed.sh'), 'utf8')).toContain('[warn] leftover-platform-package');
  });
});

// The generic verification of a published build (isolated environment, install, version, self-check, update, rollback, block) is shipped by
// @wadeck-app/shared-cli: scripts useful to several CLIs live there, nothing local. What stays here is the hooks file with what is specific to machine.
describe('the verification of the published build uses the shared scripts of shared-cli', () => {
  const workflow = readFileSync(join(repo, '.github', 'workflows', 'publish.yml'), 'utf8');
  const hooks = readFileSync(join(scripts, 'verify-hooks.sh'), 'utf8');
  const sharedDir = 'node_modules/@wadeck-app/shared-cli/ci/verify';
  // The hook names of the contract (shared-cli ci/verify/README.md).
  const knownHooks = ['verify_hook_isolate', 'verify_hook_install', 'verify_hook_after_previous_install', 'verify_hook_after_update', 'verify_hook_after_rollback', 'verify_hook_after_second_update', 'verify_hook_cleanup'];

  it.each(['verify-install.sh', 'verify-update.sh'])('publish.yml calls the shared %s with the package, the binary, the config folder variable and the hooks file', (script) => {
    const call = workflow.split('\n').find((line) => line.includes(`${sharedDir}/${script}`));
    expect(call, `no line of publish.yml calls ${sharedDir}/${script}`).toBeDefined();
    expect(call).toContain('bash ');
    expect(workflow).toContain(`${sharedDir}/${script}`);
  });

  it('publish.yml sets the inputs of the shared scripts: package, binary, config folder variable, hooks file', () => {
    expect(workflow).toContain('VERIFY_PACKAGE: "@wadeck-app/machine-cli"');
    expect(workflow).toContain('VERIFY_BIN: machine');
    expect(workflow).toContain('VERIFY_CONFIG_DIR_VAR: MACHINE_CONFIG_DIR');
    expect(workflow).toContain('VERIFY_HOOKS: packages/machine-cli/ci/scripts/verify-hooks.sh');
  });

  it('publish.yml installs the dependencies (the shared scripts come from node_modules) before the verification jobs run them', () => {
    const jobs = workflow.split(/\n {4}(?=verify-(?:install|update):)/).slice(1);
    expect(jobs).toHaveLength(2);
    for (const job of jobs) expect(job).toContain('npm ci');
  });

  // The previous published build (31f6b5e and later) has shared-updater >= 025, so the shared default (`UPDATER_ALLOW_BLOCKED=1`) lifts the block of the
  // rollback: nothing is pinned. A pin back to `remove` would hide a regression of the explicit re-install.
  it('does not pin VERIFY_UNBLOCK: the shared default (UPDATER_ALLOW_BLOCKED=1) lifts the rollback block', () => {
    expect(workflow).not.toContain('VERIFY_UNBLOCK');
  });

  // MACH-91: publish.yml (the only gate) runs these two jobs on Linux; Windows and macOS run them in the advisory cross-os.yml.
  it('the job names and the OS split are unchanged: ubuntu in publish.yml, windows and macos in cross-os.yml', () => {
    const cross = readFileSync(join(repo, '.github', 'workflows', 'cross-os.yml'), 'utf8');
    for (const job of ['verify-install', 'verify-update']) {
      const start = workflow.indexOf(`\n    ${job}:`);
      expect(start, `${job} in publish.yml`).toBeGreaterThan(-1);
      expect(workflow.slice(start, start + 600), job).toContain('runs-on: ubuntu-latest');
      const crossStart = cross.indexOf(`\n    ${job}:`);
      expect(crossStart, `${job} in cross-os.yml`).toBeGreaterThan(-1);
      expect(cross.slice(crossStart, crossStart + 700), job).toContain('os: [windows-latest, macos-latest]');
    }
  });

  it('publish.yml has no Windows or macOS job and nothing the publish waits on is advisory', () => {
    expect(workflow).not.toMatch(/windows-latest|macos-latest/);
    expect(workflow).not.toContain('matrix-gate');
  });

  it('the shared scripts the workflow calls exist in the installed shared-cli', () => {
    for (const script of ['verify-install.sh', 'verify-update.sh', 'lib.sh']) {
      expect(existsSync(join(repo, sharedDir, script)), `${sharedDir}/${script} (is @wadeck-app/shared-cli >= 2026.12.6-057 installed?)`).toBe(true);
    }
  });

  it('the hooks file is valid bash and defines only hooks of the contract', () => {
    const syntax = spawnSync(bashCommand(), ['-n', posix(join(scripts, 'verify-hooks.sh'))], { encoding: 'utf8' });
    expect(syntax.status, syntax.stderr).toBe(0);
    const hookLike = [...hooks.matchAll(/^(verify_hook_\w+)\(\)/gm)].map((m) => m[1]!);
    expect(hookLike.length).toBeGreaterThan(0);
    for (const name of hookLike) expect(knownHooks, `${name} is not a hook of the shared contract (typo?)`).toContain(name);
  });

  it('the hooks file keeps what is specific to machine: app-core isolation on a free port, the daemon steps, the app-module registration, the cleanup', () => {
    for (const needle of ['APP_CORE_CONFIG_DIR', 'APP_CORE_PORT', 'free_port', 'machine daemon', 'cli register', 'verify_hook_isolate', 'verify_hook_install', 'verify_hook_after_previous_install', 'verify_hook_after_update', 'verify_hook_cleanup']) {
      expect(hooks, needle).toContain(needle);
    }
  });

  // Generic scripts that moved to shared-cli: no local copy may come back.
  const generic = ['verify-lib.sh', 'verify-install.sh', 'verify-update.sh', 'free-port.mjs', 'previous-version.mjs'];

  it('no local copy of the generic scripts remains', () => {
    const present = readdirSync(scripts).filter((file) => generic.includes(file));
    expect(present, 'generic scripts live in shared-cli only').toEqual([]);
  });

  // The header of the hooks file names the SHARED verify-install.sh / verify-update.sh, so for the hooks only the helpers are checked.
  it('nothing calls the local copies: the workflow never names them, the hooks file never sources or runs the local helpers', () => {
    for (const file of generic) expect(workflow, file).not.toContain(`ci/scripts/${file}`);
    for (const file of ['verify-lib.sh', 'free-port.mjs', 'previous-version.mjs']) expect(hooks, file).not.toContain(file);
  });
});

// Release 2 of the removal of the Go launchers (decision 127): the pipeline builds, tests and publishes ONE package. The workflow cannot run locally, so what a
// test can do is read it: nothing Go, nothing platform package, no exec-bit restoration of a binary.
describe('the publish workflow and the ci folder carry nothing of the Go launcher', () => {
  const workflow = readFileSync(join(repo, '.github', 'workflows', 'publish.yml'), 'utf8');

  it.each([/setup-go/, /go mod download/, /goversioninfo/, /build-launcher/, /launcher/i, /platform-packages/, /restore-exec-bits/, /pin-platform/, /win32-x64/, /hash-reuse/])('publish.yml does not mention %s', (pattern) => {
    expect(workflow).not.toMatch(pattern);
  });

  it('publish.yml generates and publishes the single package with the scripts that exist', () => {
    expect(workflow).toContain('generate-dist-package.mjs');
    const used = [...workflow.matchAll(/packages\/machine-cli\/ci\/scripts\/([\w.-]+)/g)].map((m) => m[1]!);
    expect(used.length).toBeGreaterThan(0);
    for (const script of used) expect(existsSync(join(scripts, script)), script).toBe(true);
  });

  it.each(['launcher.config.json', 'launcher-main.go.tmpl', 'launcher-main_test.go', join('scripts', 'build-launcher.sh'), join('scripts', 'generate-platform-packages.mjs'), join('scripts', 'pin-platform-versions.mjs'), join('scripts', 'publish-platform-packages.mjs'), join('scripts', 'restore-exec-bits.sh')])('ci/%s is deleted', (file) => {
    expect(existsSync(join(scripts, '..', file)), file).toBe(false);
  });
});
