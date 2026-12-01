import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runSelfCheck, type SelfCheckDeps } from './selfCheck.js';

// `machine cli self-check`: run by node (never the launcher) from the NEW install, by the updater, before the update is accepted.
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
  return {
    packageRoot: packageRoot(),
    version: VERSION,
    configDir,
    nodeVersion: 'v24.1.0',
    daemonVersion: async () => undefined,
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
    expect(readdirSync(d.configDir)).toEqual([]);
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
