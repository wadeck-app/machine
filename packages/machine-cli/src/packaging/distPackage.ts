import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Writes the ONE publishable folder (spec: packaging.md 3.3, decision 127): <out>/machine-cli-dist, the package @wadeck-app/machine-cli.
// No native package, no optionalDependencies: the job runs `node machine.cjs` (decision 126).
// Input: the bundle folder (machine.cjs, machine-updater.cjs, app-module/), the shim and the root README.md.

export const DIST_PACKAGE = '@wadeck-app/machine-cli';
export const DIST_DIR = 'machine-cli-dist';
export const REGISTRY = 'https://npm.pkg.github.com';

// Exact semver (no range, no `v`, no build metadata). CalVer `2026.11.14-001-abcd1234` is a valid prerelease.
const EXACT_SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/;

export function assertExactVersion(version: string, what: string): void {
  if (!EXACT_SEMVER.test(version)) {
    throw new Error(`${what}: "${version}" is not an exact version (expected e.g. 2026.11.14-001-abcd1234); a range or an empty value cannot be published: pass the exact version`);
  }
}

export interface PackageJson {
  name: string;
  version: string;
  [field: string]: unknown;
}

export interface DistPackageOptions {
  version: string;
  /** Files and folders (relative to the package) that the package ships, beside bin/machine.js. */
  files: string[];
}

export function distPackageJson(options: DistPackageOptions): PackageJson {
  assertExactVersion(options.version, 'package');
  return {
    name: DIST_PACKAGE,
    version: options.version,
    description: 'machine: run commands on your own machines under an admin-signed allowlist.',
    type: 'commonjs',
    bin: { machine: 'bin/machine.js' },
    files: ['bin/machine.js', ...options.files],
    engines: { node: '>=24' },
    publishConfig: { registry: REGISTRY, access: 'public' },
  };
}

export interface GenerateOptions {
  outDir: string;
  /** Build version (CalVer). */
  version: string;
  bundleDir: string;
  /** ci/templates/bin-machine.cjs */
  shimPath: string;
  /** README.md of the repository root: copied into the package, npm shows it as the package page (npm packs README.md whatever `files` says). */
  readmePath: string;
  /** CI: a missing updater or app-module is an error; locally it is a warning and the file is left out. */
  strict: boolean;
}

export function writeJson(path: string, value: PackageJson): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

export function generateDistPackage(options: GenerateOptions): { warnings: string[] } {
  const warnings: string[] = [];
  if (existsSync(options.outDir)) {
    throw new Error(`${options.outDir} already exists: delete it first, generated folders are never merged`);
  }
  if (!existsSync(options.shimPath)) {
    throw new Error(`shim ${options.shimPath} not found: it ships at packages/machine-cli/ci/templates/bin-machine.cjs`);
  }
  if (!existsSync(options.readmePath)) {
    throw new Error(`readme ${options.readmePath} not found: the package page is the README.md at the repository root`);
  }
  const bundle = join(options.bundleDir, 'machine.cjs');
  if (!existsSync(bundle)) {
    throw new Error(`${bundle} not found: run npm run bundle (BUNDLE_VERSION=<version> node packages/machine-cli/scripts/bundle.mjs --out ${bundle})`);
  }

  // Validate everything before the first write: a failure leaves no half generated output.
  const files = ['machine.cjs'];
  const updater = join(options.bundleDir, 'machine-updater.cjs');
  if (existsSync(updater)) {
    files.push('machine-updater.cjs');
  } else {
    missing(options.strict, warnings, `${updater} not found: the updater entry is not built; without it \`machine cli update\` cannot work`);
  }
  const appModule = join(options.bundleDir, 'app-module');
  if (existsSync(appModule)) {
    if (!existsSync(join(appModule, 'manifest.json'))) {
      throw new Error(`${join(appModule, 'manifest.json')} not found: the app-module build is incomplete (rebuild app-module-machine)`);
    }
    files.push('app-module');
  } else {
    missing(options.strict, warnings, `${appModule} not found: the app-module is not copied into the bundle folder yet (npm run bundle:all)`);
  }
  const json = distPackageJson({ version: options.version, files });

  const dir = join(options.outDir, DIST_DIR);
  mkdirSync(join(dir, 'bin'), { recursive: true });
  writeJson(join(dir, 'package.json'), json);
  copyFileSync(options.shimPath, join(dir, 'bin', 'machine.js'));
  chmodSync(join(dir, 'bin', 'machine.js'), 0o755);
  copyFileSync(options.readmePath, join(dir, 'README.md'));
  for (const f of files) cpSync(join(options.bundleDir, f), join(dir, f), { recursive: true });
  return { warnings };
}

function missing(strict: boolean, warnings: string[], message: string): void {
  if (strict) {
    throw new Error(`${message} (strict mode; pass --no-strict only for a local build)`);
  }
  warnings.push(message);
}
