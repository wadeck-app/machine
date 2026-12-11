import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EXTENSION_BUILD_SCRIPT, EXTENSION_OUT_DIRNAME, extensionInstall } from './extensionInstall.js';
import { makeTempDir, removeTempDir } from './tempDir.testUtil.js';

// Where the signer extension is built to (always known: under the config dir) and the repository that holds its build script (only when found).

let root: string;
beforeEach(() => {
  root = makeTempDir('app-module-machine-extinstall-');
});
afterEach(() => removeTempDir(root));

function plantScript(repo: string): void {
  const file = join(repo, EXTENSION_BUILD_SCRIPT);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, '// build');
}

describe('extensionInstall', () => {
  it('outFolder is <configDir>/signer-extension, absolute', () => {
    const answer = extensionInstall(join(root, 'cfg'), root);
    expect(answer.outFolder).toBe(resolve(join(root, 'cfg', EXTENSION_OUT_DIRNAME)));
  });

  it('repoRoot is the folder found by walking up from the start folder', () => {
    plantScript(join(root, 'repo'));
    const deep = join(root, 'repo', 'packages', 'app-module-machine', 'src');
    mkdirSync(deep, { recursive: true });
    expect(extensionInstall(join(root, 'cfg'), deep).repoRoot).toBe(resolve(join(root, 'repo')));
  });

  it('repoRoot is the start folder itself when it holds the script', () => {
    plantScript(root);
    expect(extensionInstall(join(root, 'cfg'), root).repoRoot).toBe(resolve(root));
  });

  it('repoRoot is absent (not guessed) when no parent holds the script', () => {
    const answer = extensionInstall(join(root, 'cfg'), root);
    expect('repoRoot' in answer).toBe(false);
  });
});
