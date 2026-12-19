// The CalVer of the extension sources: `<date>-<counter>-<hash>` (e.g. 2026.12.19-415-06297457), the ONE derivation used by scripts/build.mjs (what the build
// carries) and by the machine module (what the page expects), so the two cannot drift. Date and counter come from git (the commits that touched the sources,
// tests excluded); the hash covers the files on disk (tests excluded, line endings normalised), so an UNCOMMITTED edit changes the version too.
// Node 24 runs the TypeScript import below directly (same as scripts/build.mjs).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { formatExtensionVersion } from '../../machine-webcrypto/src/signer/extensionVersion.ts';

/** What the extension bundle is made of, relative to the repository root (the signer sources, its icons, the webcrypto it bundles). */
export const SOURCE_DIRS = ['packages/machine-signer-extension/src', 'packages/machine-signer-extension/scripts', 'packages/machine-signer-extension/icons', 'packages/machine-webcrypto/src'];

const NOT_A_SOURCE = /\.test\.[cm]?[jt]sx?$/;
const SKIPPED_DIRS = new Set(['node_modules', 'dist']);

function defaultGit(repoRoot) {
  return (args) => execFileSync('git', ['-C', repoRoot, ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function sourceFiles(repoRoot) {
  const found = [];
  const walk = (rel) => {
    for (const name of readdirSync(join(repoRoot, rel)).sort()) {
      const child = `${rel}/${name}`;
      if (statSync(join(repoRoot, child)).isDirectory()) {
        if (!SKIPPED_DIRS.has(name)) walk(child);
      } else if (!NOT_A_SOURCE.test(name)) {
        found.push(child);
      }
    }
  };
  for (const dir of SOURCE_DIRS) walk(dir);
  return found;
}

function hashOfSources(repoRoot) {
  const hash = createHash('sha256');
  for (const rel of sourceFiles(repoRoot)) {
    // CRLF and LF are the same source: a Windows checkout and a Linux one give the same version.
    const text = readFileSync(join(repoRoot, rel)).toString('latin1').replace(/\r\n/g, '\n');
    hash.update(`${rel}\0${text}\0`, 'latin1');
  }
  return hash.digest('hex').slice(0, 8);
}

/**
 * The version of the sources under `repoRoot`. Throws with the cause and the fix when git or the sources cannot be read: no silent default version
 * (the build then takes the version from `--build-version`).
 */
export function computeSourceVersion(repoRoot, options = {}) {
  const git = options.git ?? defaultGit(repoRoot);
  const fix = 'build from a checkout of the machine repository (git on PATH), or pass the version explicitly: --build-version <date>-<counter>-<hash8>, e.g. 2026.12.19-415-06297457';
  const scope = [...SOURCE_DIRS, ':(exclude,glob)**/*.test.*'];
  let date;
  let count;
  try {
    date = git(['log', '-n1', '--format=%cs', '--', ...scope]);
    count = git(['rev-list', '--count', 'HEAD', '--', ...scope]);
  } catch (e) {
    throw new Error(`cannot read the git history of the extension sources in ${repoRoot} (${e instanceof Error ? e.message.split('\n')[0] : String(e)}): ${fix}`);
  }
  if (date === '') throw new Error(`no git commit touches the extension sources in ${repoRoot}: commit them first, or ${fix}`);
  let hash;
  try {
    hash = hashOfSources(repoRoot);
  } catch (e) {
    throw new Error(`cannot read the extension sources in ${repoRoot} (${e instanceof Error ? e.message : String(e)}): ${fix}`);
  }
  return formatExtensionVersion({ date, count: Number(count), hash });
}
