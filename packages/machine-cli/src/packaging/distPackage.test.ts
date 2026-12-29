import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DIST_DIR, assertExactVersion, distPackageJson, generateDistPackage } from './distPackage.ts';
import { parseJsonObject } from '@wadeck-app/machine-core';

const BUILD = '2026.11.14-003-cafebabe';
let root: string;
let bundle: string;
let out: string;
const SHIM = join(__dirname, '..', '..', 'ci', 'templates', 'bin-machine.cjs');
const README = join(__dirname, '..', '..', '..', '..', 'README.md');

function seed(): void {
  writeFileSync(join(bundle, 'machine.cjs'), '// bundle');
  writeFileSync(join(bundle, 'machine-updater.cjs'), '// updater');
  mkdirSync(join(bundle, 'app-module'), { recursive: true });
  writeFileSync(join(bundle, 'app-module', 'manifest.json'), '{}');
}
const json = (p: string): Record<string, unknown> => parseJsonObject(readFileSync(p, 'utf8'), 'the parsed JSON');
const opts = (over = {}) => ({ outDir: out, version: BUILD, bundleDir: bundle, shimPath: SHIM, readmePath: README, strict: true, ...over });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'machine-dist-'));
  bundle = join(root, 'bundle');
  out = join(root, 'out');
  mkdirSync(bundle, { recursive: true });
  seed();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('distPackageJson', () => {
  it('the one package: bin, engines, commonjs, files, and no optionalDependencies (release 2 of the removal of the launchers)', () => {
    const pkg = distPackageJson({ version: BUILD, files: ['machine.cjs'] });
    expect(pkg.name).toBe('@wadeck-app/machine-cli');
    expect(pkg.bin).toEqual({ machine: 'bin/machine.js' });
    expect(pkg.engines).toEqual({ node: '>=24' });
    expect(pkg.type).toBe('commonjs');
    expect(pkg.files).toEqual(['bin/machine.js', 'machine.cjs']);
    expect(pkg).not.toHaveProperty('optionalDependencies');
    expect(pkg).not.toHaveProperty('private');
    expect(JSON.stringify(pkg)).not.toMatch(/machine-cli-(win32|darwin|linux)|latest/);
  });

  it('refuses a range or an empty version', () => {
    expect(() => distPackageJson({ version: '>=0.0.0-0', files: [] })).toThrow(/not an exact version/);
    expect(() => distPackageJson({ version: '', files: [] })).toThrow(/not an exact version/);
  });
});

describe('assertExactVersion', () => {
  it('accepts CalVer, refuses ranges', () => {
    expect(() => assertExactVersion(BUILD, 'v')).not.toThrow();
    for (const bad of ['latest', '1.x', '~1.0.0', 'v1.0.0', '1.0']) expect(() => assertExactVersion(bad, 'v')).toThrow();
  });
});

describe('generateDistPackage', () => {
  it('writes the single package folder: shim, bundle, updater, app-module, README; no platform folder', () => {
    const { warnings } = generateDistPackage(opts());
    expect(warnings).toEqual([]);
    const dir = join(out, DIST_DIR);
    expect(json(join(dir, 'package.json')).version).toBe(BUILD);
    for (const f of ['bin/machine.js', 'machine.cjs', 'machine-updater.cjs', 'app-module/manifest.json', 'README.md']) expect(existsSync(join(dir, f)), f).toBe(true);
    expect(json(join(dir, 'package.json')).files).toEqual(['bin/machine.js', 'machine.cjs', 'machine-updater.cjs', 'app-module']);
    expect(existsSync(join(out, 'machine-cli-linux-x64'))).toBe(false);
    expect(readFileSync(join(dir, 'README.md'), 'utf8')).toBe(readFileSync(README, 'utf8'));
  });

  it('fails when the README is missing', () => {
    expect(() => generateDistPackage(opts({ readmePath: join(root, 'absent.md') }))).toThrow(/absent\.md.*not found/s);
  });

  it('fails when the bundle is missing, naming the build command', () => {
    rmSync(join(bundle, 'machine.cjs'));
    expect(() => generateDistPackage(opts())).toThrow(/machine\.cjs.*npm run bundle/s);
  });

  it('strict: a missing updater is an error; not strict: a warning and absent from files', () => {
    rmSync(join(bundle, 'machine-updater.cjs'));
    expect(() => generateDistPackage(opts())).toThrow(/machine-updater\.cjs/);
    const { warnings } = generateDistPackage(opts({ strict: false }));
    expect(warnings.join('\n')).toMatch(/machine-updater\.cjs/);
    expect(json(join(out, DIST_DIR, 'package.json')).files).not.toContain('machine-updater.cjs');
  });

  it('an app-module without manifest.json is an error', () => {
    rmSync(join(bundle, 'app-module', 'manifest.json'));
    expect(() => generateDistPackage(opts())).toThrow(/manifest\.json/);
  });

  it('refuses an existing output folder rather than mixing generations', () => {
    mkdirSync(out);
    expect(() => generateDistPackage(opts())).toThrow(/already exists/);
  });
});
