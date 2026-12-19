import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseExtensionVersion } from '@wadeck-app/machine-webcrypto';
import { SOURCE_DIRS, computeSourceVersion } from '../scripts/sourceVersion.mjs';

// The version of the extension sources: date and counter from git (commits that touched the sources, tests excluded), hash of the files on disk (so an
// uncommitted edit changes it). Same function for the build and for the module that says which version the page expects.

let repo: string;
const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.net', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.net' };
const git = (...args: string[]): string => execFileSync('git', args, { cwd: repo, env, windowsHide: true, encoding: 'utf8' });
const write = (rel: string, text: string): void => {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
};
const commit = (date: string): void => {
  git('add', '-A');
  execFileSync('git', ['commit', '-q', '-m', 'x'], { cwd: repo, windowsHide: true, env: { ...env, GIT_COMMITTER_DATE: `${date}T10:00:00`, GIT_AUTHOR_DATE: `${date}T10:00:00` } });
};
const SRC = 'packages/machine-signer-extension/src/signerCore.ts';

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'machine-srcversion-'));
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  write(SRC, 'export const a = 1;\n');
  write('packages/machine-signer-extension/icons/icon-16.png', 'png');
  write('packages/machine-signer-extension/scripts/build.mjs', 'build');
  write('packages/machine-webcrypto/src/signer/x.ts', 'export {};\n');
  write('packages/other/y.ts', 'unrelated\n');
  commit('2026-12-18');
});
afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe('computeSourceVersion', () => {
  it('names the sources it covers (the extension, its icons and the webcrypto it bundles)', () => {
    expect(SOURCE_DIRS).toEqual(expect.arrayContaining(['packages/machine-signer-extension/src', 'packages/machine-signer-extension/icons', 'packages/machine-webcrypto/src']));
  });

  it('is a CalVer: date of the last source commit, counter, hash', () => {
    const v = parseExtensionVersion(computeSourceVersion(repo));
    expect(v).toMatchObject({ date: '2026.12.18', count: 1 });
  });

  it('the same sources give the same version', () => {
    expect(computeSourceVersion(repo)).toBe(computeSourceVersion(repo));
  });

  it('an uncommitted edit of a source changes the hash only (date and counter stay)', () => {
    const before = parseExtensionVersion(computeSourceVersion(repo));
    write(SRC, 'export const a = 2;\n');
    const after = parseExtensionVersion(computeSourceVersion(repo));
    expect(after?.hash).not.toBe(before?.hash);
    expect([after?.date, after?.count]).toEqual([before?.date, before?.count]);
  });

  it('a commit of a source change raises the counter and moves the date', () => {
    write(SRC, 'export const a = 2;\n');
    commit('2026-12-19');
    expect(parseExtensionVersion(computeSourceVersion(repo))).toMatchObject({ date: '2026.12.19', count: 2 });
  });

  it('a test file, a file outside the sources and a line ending change nothing', () => {
    const before = computeSourceVersion(repo);
    write('packages/machine-signer-extension/src/signerCore.test.ts', 'a test');
    write('packages/other/y.ts', 'changed\n');
    commit('2026-12-20');
    expect(computeSourceVersion(repo)).toBe(before);
    write(SRC, 'export const a = 1;\r\n');
    expect(computeSourceVersion(repo)).toBe(before);
  });

  it('git failing is an error that names the cause and the --build-version fix', () => {
    const failing = () => {
      throw new Error('spawn git ENOENT');
    };
    expect(() => computeSourceVersion(repo, { git: failing })).toThrow(/git.*ENOENT[\s\S]*--build-version/);
  });

  it('a folder that is not a repository is an error naming the folder', () => {
    const plain = mkdtempSync(join(tmpdir(), 'machine-srcversion-plain-'));
    try {
      expect(() => computeSourceVersion(plain)).toThrow(/--build-version/);
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });
});
