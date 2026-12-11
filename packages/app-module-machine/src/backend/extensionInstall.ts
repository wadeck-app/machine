import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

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
    if (parent === dir) return answer;
    dir = parent;
  }
}
