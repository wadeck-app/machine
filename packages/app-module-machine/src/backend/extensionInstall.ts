import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { getErrorMessage } from '@wadeck-app/machine-core';

// Where the page tells the human to build and load the signer extension (spec browser-signer-extension.md section 11). The CLI is a bundle, so the repository is
// NOT knowable in general: `repoRoot` is only given when a parent of the start folder holds the build script, and is left out otherwise (never guessed).

/** The build script, relative to the repository root. */
export const EXTENSION_BUILD_SCRIPT = join('packages', 'machine-signer-extension', 'scripts', 'build.mjs');

/** The folder of the config dir the extension is built into. */
export const EXTENSION_OUT_DIRNAME = 'signer-extension';

export interface ExtensionInstall {
  /** Absolute folder to build into and to choose in "Load unpacked". */
  outFolder: string;
  /** Absolute repository root, when found by walking up from the start folder. */
  repoRoot?: string;
}

export function extensionInstall(configDir: string, startFolder: string): ExtensionInstall {
  const answer: ExtensionInstall = { outFolder: resolve(join(configDir, EXTENSION_OUT_DIRNAME)) };
  let dir = resolve(startFolder);
  for (;;) {
    if (existsSync(join(dir, EXTENSION_BUILD_SCRIPT))) {
      answer.repoRoot = dir;
      return answer;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return answer;
    }
    dir = parent;
  }
}

/** Computes the version of the extension sources under a repository root: `scripts/sourceVersion.mjs` of the extension package, loaded from the repository itself. */
export type SourceVersionLoader = (repoRoot: string) => Promise<(repoRoot: string) => string>;

const defaultLoader: SourceVersionLoader = async (repoRoot) => {
  const script = join(repoRoot, 'packages', 'machine-signer-extension', 'scripts', 'sourceVersion.mjs');
  const loaded = (await import(pathToFileURL(script).href)) as { computeSourceVersion?: (root: string) => string };
  if (typeof loaded.computeSourceVersion !== 'function') {
    throw new Error(`${script} has no computeSourceVersion`);
  }
  return loaded.computeSourceVersion;
};

export interface ExpectedExtensionVersion {
  /** The version of the extension sources in the repository, as the build of the extension computes it. */
  expectedVersion?: string;
  /** Why it could not be computed (cause and fix). */
  versionProblem?: string;
}

/**
 * The extension version this page expects: computed NOW from the sources of the repository (the same function as `scripts/build.mjs`, loaded from the repository
 * itself), so it cannot drift from what a rebuild gives. A bundled module with no repository next to it cannot say: the problem is returned, never a guess.
 */
export async function expectedExtensionVersion(repoRoot: string | undefined, load: SourceVersionLoader = defaultLoader): Promise<ExpectedExtensionVersion> {
  if (repoRoot === undefined) {
    return { versionProblem: 'the machine repository was not found next to the module, so the expected extension version is unknown: start the machine module from a folder inside your machine repository' };
  }
  try {
    const compute = await load(repoRoot);
    return { expectedVersion: compute(repoRoot) };
  } catch (e) {
    return { versionProblem: `could not compute the expected extension version (${getErrorMessage(e)}): check that git is on the PATH of the machine module and that ${repoRoot} is a git checkout of the machine repository` };
  }
}
