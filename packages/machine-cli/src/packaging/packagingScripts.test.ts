import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// T5/T6 of packaging.md: the real script, run in a temp folder; npm pack --dry-run needs no registry and no network.
const scripts = resolve(import.meta.dirname, '..', '..', 'ci', 'scripts');
const BUILD = '2026.11.14-003-cafebabe';
let root: string;

function node(script: string, args: string[]): { status: number | null; out: string } {
  const r = spawnSync(process.execPath, [join(scripts, script), ...args], { encoding: 'utf8' });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'machine-pkgscripts-'));
  mkdirSync(join(root, 'bundle', 'app-module'), { recursive: true });
  writeFileSync(join(root, 'bundle', 'machine.cjs'), '//');
  writeFileSync(join(root, 'bundle', 'machine-updater.cjs'), '//');
  writeFileSync(join(root, 'bundle', 'app-module', 'manifest.json'), '{}');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const gen = (extra: string[] = []) => node('generate-dist-package.mjs', ['--out', join(root, 'out'), '--version', BUILD, '--bundle-dir', join(root, 'bundle'), ...extra]);

describe('generate-dist-package.mjs', () => {
  it('generates the single package: exact version, no optionalDependencies, no placeholder', () => {
    const g = gen();
    expect(g.out).toContain('[ok]');
    expect(g.status).toBe(0);
    const pkg = JSON.parse(readFileSync(join(root, 'out', 'machine-cli-dist', 'package.json'), 'utf8')) as { version: string; optionalDependencies?: unknown; private?: boolean };
    expect(pkg.version).toBe(BUILD);
    expect(pkg.optionalDependencies).toBeUndefined();
    expect(pkg.private).toBeUndefined();
    expect(JSON.stringify(pkg)).not.toMatch(/>=0\.0\.0-0|latest/);
  });

  it('fails loudly (exit 1, cause and fix) when the bundle is missing', () => {
    rmSync(join(root, 'bundle', 'machine.cjs'));
    const g = gen();
    expect(g.status).toBe(1);
    expect(g.out).toMatch(/\[fail\].*machine\.cjs.*npm run bundle/s);
  });

  it('without --out / --version / with a typo names the usage', () => {
    for (const args of [[], ['--out', join(root, 'x')], ['--bogus']]) {
      const g = node('generate-dist-package.mjs', args);
      expect(g.status).toBe(1);
      expect(g.out).toMatch(/\[fail\].*usage/);
    }
  });

  it('npm pack --dry-run of the generated folder lists the expected files', () => {
    gen();
    // shell: true because npm is npm.cmd on Windows; the arguments are fixed.
    const dir = join(root, 'out', 'machine-cli-dist');
    const r = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: dir, encoding: 'utf8', shell: true });
    if (r.status !== 0) {
      throw new Error(`npm pack --dry-run failed in ${dir}: ${r.stderr}${r.stdout}`);
    }
    const parsed = JSON.parse(r.stdout) as Array<{ files: Array<{ path: string }> }>;
    const files = (parsed[0] as { files: Array<{ path: string }> }).files.map((f) => f.path.replaceAll('\\', '/')).sort();
    // README.md is packed by npm whatever `files` says: it is the package page.
    expect(files).toEqual(['README.md', 'app-module/manifest.json', 'bin/machine.js', 'machine-updater.cjs', 'machine.cjs', 'package.json']);
  });
});
