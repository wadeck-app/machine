import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  GENERATION_PATTERN,
  assessStore,
  collectGarbage,
  commitGeneration,
  generationName,
  loadNewestGeneration,
  probeHardLinks,
  readMirror,
  UNSUPPORTED_CODES,
  type StoreFs,
} from '@wadeck-app/machine-core';
import { createNodeStoreEnv, createNodeStoreFs } from './storeFs.js';

// REAL file system, a fresh sub-folder of os.tmpdir() (and of MACHINE_STORE_TEST_DIR when set, to probe another volume), removed in afterAll. The hard link is
// the commit primitive of the policy store: when this file system cannot create one the suite FAILS with the reason, it never skips.

const roots: string[] = [];
const fs = createNodeStoreFs();
const env = createNodeStoreEnv();

function freshDir(base: string): string {
  mkdirSync(base, { recursive: true });
  const root = mkdtempSync(join(base, 'machine-store-test-'));
  roots.push(root);
  return root;
}

afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

const bases: [string, string][] = [['os.tmpdir()', tmpdir()]];
const extra = process.env.MACHINE_STORE_TEST_DIR;
if (extra !== undefined && extra !== '') {
  bases.push(['MACHINE_STORE_TEST_DIR', extra]);
}

function requireHardLinks(label: string, dir: string, f: StoreFs): void {
  const a = f.join(dir, 'link-a');
  const b = f.join(dir, 'link-b');
  f.createFileSynced(a, 'x');
  try {
    f.link(a, b);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? 'no code';
    const hint = UNSUPPORTED_CODES.has(code) || code === 'EPERM' ? 'this file system does not support hard links' : 'the link failed';
    throw new Error(`HARD LINKS NOT AVAILABLE on ${label} (${dir}): ${hint} (${code}). The policy store needs exclusive hard links as its commit primitive: run these tests on an NTFS, ext4 or APFS volume (set MACHINE_STORE_TEST_DIR to such a folder), or fix the volume. This test does not skip on purpose.`);
  }
}

describe.each(bases)('real file system: %s', (label, base) => {
  it('hard link primitive: a second name for the same file, EEXIST on an existing target, ENOENT on a missing source', () => {
    const dir = freshDir(base);
    requireHardLinks(label, dir, fs);
    const a = fs.join(dir, 'link-a');
    const b = fs.join(dir, 'link-b');
    expect(statSync(a).nlink).toBe(2);
    expect(fs.readFile(b)).toBe('x');
    expect(() => fs.link(a, b)).toThrow(expect.objectContaining({ code: 'EEXIST' }));
    expect(() => fs.link(fs.join(dir, 'nope'), fs.join(dir, 'other'))).toThrow(expect.objectContaining({ code: 'ENOENT' }));
    fs.unlink(a);
    expect(fs.readFile(b)).toBe('x');
    expect(() => fs.createFileSynced(b, 'again')).toThrow(expect.objectContaining({ code: 'EEXIST' }));
  });

  it('the probe reports supported and leaves nothing behind', () => {
    const dir = freshDir(base);
    requireHardLinks(label, dir, fs);
    fs.unlink(fs.join(dir, 'link-a'));
    fs.unlink(fs.join(dir, 'link-b'));
    expect(probeHardLinks(fs, env, dir)).toEqual({ state: 'supported' });
    expect(fs.list(dir)).toEqual([]);
  });

  it('commit, read back, mirror, load, rolled-back detection and garbage collection on real files', () => {
    const dir = freshDir(base);
    requireHardLinks(label, dir, fs);
    fs.unlink(fs.join(dir, 'link-a'));
    fs.unlink(fs.join(dir, 'link-b'));
    const opts = { dir, mirrorFile: join(dir, 'policy-state.json') };
    const add = (token: string) =>
      commitGeneration(fs, env, opts, (cur) => {
        const items = cur.state === 'ok' ? (cur.record.items as string[]) : [];
        if (items.includes(token)) {
          return { abort: 'already' };
        }
        return { write: { version: items.length + 1, highestSeen: items.length + 1, items: [...items, token] }, result: 'new' };
      });
    for (const t of ['a', 'b', 'c', 'd', 'e']) expect(add(t)).toMatchObject({ status: 'committed', mirror: { ok: true } });
    expect(add('c')).toMatchObject({ status: 'aborted' });
    const loaded = loadNewestGeneration(fs, env, dir);
    expect(loaded).toMatchObject({ state: 'ok', gen: 5 });
    expect(readMirror(fs, opts.mirrorFile)).toEqual({ v: 1, version: 5, highestSeen: 5, gen: 5 });
    expect(assessStore(loaded, readMirror(fs, opts.mirrorFile))).toEqual({ status: 'ok' });
    expect(fs.list(dir).filter((n) => n.startsWith('policy-store.tmp.'))).toEqual([]);

    // The link count of a published generation is 1 once the temp name is removed.
    expect(statSync(join(dir, generationName(5))).nlink).toBe(1);

    const gc = collectGarbage(fs, env, dir);
    expect(gc.deletedGenerations).toEqual([generationName(1), generationName(2)]);
    expect(fs.list(dir).filter((n) => GENERATION_PATTERN.test(n))).toHaveLength(3);

    // Deleting the top generation is detected through the mirror.
    fs.unlink(join(dir, generationName(5)));
    expect(assessStore(loadNewestGeneration(fs, env, dir), readMirror(fs, opts.mirrorFile))).toMatchObject({ status: 'rolled-back', reason: 'generation' });
  });

  it('a corrupt mirror on disk is reported loudly and left untouched', () => {
    const dir = freshDir(base);
    requireHardLinks(label, dir, fs);
    fs.unlink(fs.join(dir, 'link-a'));
    fs.unlink(fs.join(dir, 'link-b'));
    const mirrorFile = join(dir, 'policy-state.json');
    writeFileSync(mirrorFile, 'oops');
    const r = commitGeneration(fs, env, { dir, mirrorFile }, () => ({ write: { version: 1, highestSeen: 1 }, result: 'x' }));
    expect(r).toMatchObject({ status: 'committed', mirror: { ok: false } });
  });
});
