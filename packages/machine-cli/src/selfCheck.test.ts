import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { recordAppCoreStatus } from './appCoreStatus.js';
import { runSelfCheck, type SelfCheckDeps } from './selfCheck.js';

// `machine cli self-check`: run by node from the NEW install, by the updater, before the update is accepted.
// It must not read the identity or ask for a passphrase.

const VERSION = '2026.11.14-592-bbbbbbbb';
const roots: string[] = [];
afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop() as string, { recursive: true, force: true });
});
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'machine-selfcheck-'));
  roots.push(d);
  return d;
}

// A package folder with the files a published install ships next to the bundle.
function packageRoot(): string {
  // <node_modules>/@wadeck-app/machine-cli: the folder above is the scope folder where a leftover platform package would sit.
  const d = join(tmp(), '@wadeck-app', 'machine-cli');
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'machine-updater.cjs'), '');
  mkdirSync(join(d, 'app-module'));
  writeFileSync(join(d, 'app-module', 'manifest.json'), '{}');
  return d;
}

function deps(over: Partial<SelfCheckDeps> = {}): SelfCheckDeps {
  const configDir = tmp();
  // A sane install: app-core is there and the module was registered with this version (the app-core checks have their own describe below).
  const appCoreConfigDir = join(tmp(), 'app-core');
  mkdirSync(appCoreConfigDir);
  recordAppCoreStatus(configDir, { outcome: 'ok', stamp: VERSION, at: 1 });
  return {
    packageRoot: packageRoot(),
    version: VERSION,
    configDir,
    nodeVersion: 'v24.1.0',
    daemonVersion: async () => undefined,
    appCoreConfigDir,
    ...over,
  };
}

const names = (r: Awaited<ReturnType<typeof runSelfCheck>>) => r.checks.map((c) => `${c.ok ? 'ok' : 'fail'} ${c.name}`);

describe('machine cli self-check', () => {
  it('passes on a sane install and reports every check', async () => {
    const r = await runSelfCheck(deps());
    expect(r.ok).toBe(true);
    expect(r.checks.every((c) => c.ok)).toBe(true);
    expect(names(r).join('\n')).toMatch(/version/);
    expect(names(r).join('\n')).toMatch(/node/);
    expect(names(r).join('\n')).toMatch(/config-dir/);
    expect(names(r).join('\n')).not.toMatch(/launcher|platform-package/);
  });

  it('fails on a version that is not a CalVer release (a dev build must never be accepted as an update)', async () => {
    const r = await runSelfCheck(deps({ version: '0.1.0' }));
    expect(r.ok).toBe(false);
    expect(r.checks.find((c) => c.name === 'version')?.detail).toMatch(/0\.1\.0.*not a release/);
  });

  it('fails on node older than 24 and names the requirement', async () => {
    const r = await runSelfCheck(deps({ nodeVersion: 'v20.11.0' }));
    expect(r.ok).toBe(false);
    expect(r.checks.find((c) => c.name === 'node')?.detail).toMatch(/v20\.11\.0.*24/);
  });

  it('fails when the configuration directory cannot be written, naming it', async () => {
    const dir = tmp();
    const file = join(dir, 'not-a-dir');
    writeFileSync(file, 'x');
    const r = await runSelfCheck(deps({ configDir: join(file, 'cfg') }));
    expect(r.ok).toBe(false);
    expect(r.checks.find((c) => c.name === 'config-dir')?.detail).toContain(join(file, 'cfg'));
  });

  it('fails when machine-updater.cjs is not next to the bundle: the next update could not run, in silence', async () => {
    const root = packageRoot();
    rmSync(join(root, 'machine-updater.cjs'));
    const r = await runSelfCheck(deps({ packageRoot: root }));
    expect(r.ok).toBe(false);
    const c = r.checks.find((x) => x.name === 'updater-bundle');
    expect(c?.ok).toBe(false);
    expect(c?.detail).toContain(join(root, 'machine-updater.cjs'));
    expect(c?.detail).toMatch(/npm install -g/);
  });

  it('fails when app-module/manifest.json is not next to the bundle', async () => {
    const root = packageRoot();
    rmSync(join(root, 'app-module'), { recursive: true });
    const r = await runSelfCheck(deps({ packageRoot: root }));
    expect(r.ok).toBe(false);
    const c = r.checks.find((x) => x.name === 'app-module');
    expect(c?.ok).toBe(false);
    expect(c?.detail).toContain(join(root, 'app-module', 'manifest.json'));
  });

  it('leaves no probe file behind in the configuration directory, and creates no bin folder (the launcher is gone)', async () => {
    const d = deps();
    await runSelfCheck(d);
    const { readdirSync } = await import('node:fs');
    // Only the record the test setup wrote: the self-check itself writes nothing.
    expect(readdirSync(d.configDir)).toEqual(['app-core-registration.json']);
    chmodSync(d.configDir, 0o700);
  });

  it('a release without any platform package, wrapper pin or staged launcher folder passes (nothing of the launcher is required)', async () => {
    const r = await runSelfCheck(deps());
    expect(r.ok).toBe(true);
    expect(r.checks.some((c) => c.warn === true)).toBe(false);
  });

  describe('a platform package left on its own next to the main package', () => {
    const leftover = (d: SelfCheckDeps, name: string) => mkdirSync(join(dirname(d.packageRoot), name), { recursive: true });

    it('only WARNS, names the folder and the exact npm uninstall -g command, and the self-check still passes (the update is not rolled back)', async () => {
      const d = deps();
      leftover(d, 'machine-cli-darwin-arm64');
      const r = await runSelfCheck(d);
      expect(r.ok).toBe(true);
      const c = r.checks.find((x) => x.warn === true);
      expect(c?.ok).toBe(true);
      expect(c?.detail).toContain('npm uninstall -g @wadeck-app/machine-cli-darwin-arm64');
      expect(c?.detail).toContain(join(dirname(d.packageRoot), 'machine-cli-darwin-arm64'));
      expect(c?.detail).toMatch(/unsigned/);
    });

    it('each leftover is named once, the others are not', async () => {
      const d = deps();
      leftover(d, 'machine-cli-win32-x64');
      leftover(d, 'machine-cli-linux-x64');
      const detail = (await runSelfCheck(d)).checks.filter((x) => x.warn === true).map((x) => x.detail ?? '').join('\n');
      expect(detail).toContain('npm uninstall -g @wadeck-app/machine-cli-win32-x64');
      expect(detail).toContain('npm uninstall -g @wadeck-app/machine-cli-linux-x64');
      expect(detail).not.toContain('darwin-arm64');
    });

    it('a folder that cannot be looked at (not ENOENT) is a warning with its cause, never a failure and never silent', async () => {
      const d = deps({
        stat: () => {
          throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
        },
      });
      const r = await runSelfCheck(d);
      expect(r.ok).toBe(true);
      expect(r.checks.find((x) => x.warn === true)?.detail).toMatch(/EACCES.*permission/);
    });
  });

  describe('a platform package nested inside the main package', () => {
    const nestedScope = (d: SelfCheckDeps) => join(d.packageRoot, 'node_modules', '@wadeck-app');
    const nested = (d: SelfCheckDeps, name: string) => mkdirSync(join(nestedScope(d), name), { recursive: true });

    it('is found too: a warning naming the nested folder and the npm uninstall -g command, the self-check still passes', async () => {
      const d = deps();
      nested(d, 'machine-cli-linux-x64');
      const r = await runSelfCheck(d);
      expect(r.ok).toBe(true);
      const c = r.checks.find((x) => x.warn === true);
      expect(c?.detail).toContain(join(nestedScope(d), 'machine-cli-linux-x64'));
      expect(c?.detail).toContain('npm uninstall -g @wadeck-app/machine-cli-linux-x64');
    });

    it('an unreadable nested folder is reported with its path and cause, never silent', async () => {
      const d = deps({
        stat: (p: string) => {
          if (p.includes('node_modules')) {
            throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
          }
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        },
      });
      const r = await runSelfCheck(d);
      expect(r.ok).toBe(true);
      const detail = r.checks.filter((x) => x.warn === true).map((x) => x.detail ?? '').join('\n');
      expect(detail).toContain(nestedScope(d));
      expect(detail).toMatch(/EACCES.*permission/);
      expect(detail).toMatch(/Fix:/);
    });
  });

  it('reports the running daemon version as information and never fails on it (it still runs the old version before post-update)', async () => {
    const r = await runSelfCheck(deps({ daemonVersion: async () => '2026.11.14-590-aaaaaaaa' }));
    expect(r.ok).toBe(true);
    expect(names(r).join('\n')).toMatch(/daemon.*2026\.11\.14-590-aaaaaaaa/);
  });

  it('a daemon that cannot be queried is information too, not a failure', async () => {
    const r = await runSelfCheck(
      deps({
        daemonVersion: async () => {
          throw new Error('refused');
        },
      }),
    );
    expect(r.ok).toBe(true);
    expect(names(r).join('\n')).toMatch(/daemon.*refused/);
  });
});

describe('machine cli self-check: app-core module (#198)', () => {
  const check = (r: Awaited<ReturnType<typeof runSelfCheck>>) => r.checks.find((c) => c.name === 'app-core-module');

  it('app-core not installed: a warning (never a failure, an update must not roll back for it) with the fix', async () => {
    const r = await runSelfCheck(deps({ appCoreConfigDir: join(tmp(), 'no-app-core') }));
    expect(r.ok).toBe(true);
    expect(check(r)).toMatchObject({ ok: true, warn: true });
    expect(check(r)?.detail).toMatch(/app-core is not installed.*machine cli register/);
  });

  it('installed but never registered: a warning with the command', async () => {
    const appCoreConfigDir = join(tmp(), 'app-core');
    mkdirSync(appCoreConfigDir);
    const d = deps({ appCoreConfigDir });
    rmSync(join(d.configDir, 'app-core-registration.json'));
    const r = await runSelfCheck(d);
    expect(r.ok).toBe(true);
    expect(check(r)).toMatchObject({ warn: true });
    expect(check(r)?.detail).toMatch(/never attempted.*machine cli register/);
  });

  it('failed: a warning with the recorded cause', async () => {
    const appCoreConfigDir = join(tmp(), 'app-core');
    mkdirSync(appCoreConfigDir);
    const d = deps({ appCoreConfigDir });
    recordAppCoreStatus(d.configDir, { outcome: 'failed', stamp: VERSION, detail: 'app-core refused the module', at: 1 });
    const r = await runSelfCheck(d);
    expect(r.ok).toBe(true);
    expect(check(r)).toMatchObject({ warn: true });
    expect(check(r)?.detail).toContain('app-core refused the module');
  });

  it('registered: a plain ok check, even when the stamp is the previous version (post-update restarts the daemon, which registers again)', async () => {
    const appCoreConfigDir = join(tmp(), 'app-core');
    mkdirSync(appCoreConfigDir);
    const d = deps({ appCoreConfigDir });
    recordAppCoreStatus(d.configDir, { outcome: 'ok', stamp: '2026.01.01-001-aaaaaaaa', at: 1 });
    const c = check(await runSelfCheck(d));
    expect(c?.ok).toBe(true);
    expect(c?.warn).toBeUndefined();
  });
});
