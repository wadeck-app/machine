import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EXTENSION_BUILD_SCRIPT, EXTENSION_OUT_DIRNAME, expectedExtensionVersion, extensionInstall } from './extensionInstall.js';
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

describe('expectedExtensionVersion', () => {
  const real = (): string => {
    const repo = extensionInstall(join(root, 'cfg'), process.cwd()).repoRoot;
    if (repo === undefined) {
      throw new Error('the tests must run inside the machine repository (no build script found above ' + process.cwd() + ')');
    }
    return repo;
  };

  it('computes the version of the sources of the repository with the same function as the extension build', async () => {
    const answer = await expectedExtensionVersion(real());
    expect(answer.versionProblem).toBeUndefined();
    expect(answer.expectedVersion).toMatch(/^\d{4}\.\d{2}\.\d{2}-\d+-[0-9a-f]{8}$/);
    const { computeSourceVersion } = await import('../../../machine-signer-extension/scripts/sourceVersion.mjs');
    expect(answer.expectedVersion).toBe(computeSourceVersion(real()));
  });

  it('no repository found: no version, and a problem that names the cause and the fix (never a guess)', async () => {
    const answer = await expectedExtensionVersion(undefined);
    expect(answer.expectedVersion).toBeUndefined();
    expect(answer.versionProblem).toMatch(/repository/);
    expect(answer.versionProblem).toMatch(/start the machine module from/i);
  });

  it('a failing computation (no git) is a problem with its cause', async () => {
    const answer = await expectedExtensionVersion(real(), async () => () => { throw new Error('spawn git ENOENT'); });
    expect(answer.expectedVersion).toBeUndefined();
    expect(answer.versionProblem).toContain('spawn git ENOENT');
  });

  it('a script that cannot be loaded is a problem with its cause', async () => {
    const answer = await expectedExtensionVersion(real(), async () => { throw new Error('Cannot find module'); });
    expect(answer.versionProblem).toContain('Cannot find module');
  });
});
