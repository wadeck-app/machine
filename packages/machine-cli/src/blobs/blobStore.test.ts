import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_ATTACHMENT_BYTES, type PurgeInput } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BlobStore } from './blobStore.js';

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

let dir: string;
let clock: number;
let store: BlobStore;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-blobs-'));
  clock = 1_000_000;
  store = new BlobStore(dir, () => clock);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const source = (content: string): string => {
  const file = join(dir, 'source.bin');
  writeFileSync(file, content);
  return file;
};
const blobs = (...names: string[]): string => join(dir, 'blobs', ...names);
const sweepInput = (extra: Partial<PurgeInput> = {}) => ({ pinned: new Set<string>(), ownDone: 0, peerDone: [], keepDays: 30, maxBytes: 1000, incomingBytes: 0, ...extra });

describe('BlobStore ingest', () => {
  it('copies and hashes: the source may be removed afterwards', () => {
    const file = source('hello');
    expect(store.ingest(file)).toEqual({ sha256: sha('hello'), size: 5 });
    rmSync(file);
    expect(readFileSync(store.path(sha('hello')), 'utf8')).toBe('hello');
    expect(store.has(sha('hello'))).toBe(true);
    expect(new BlobStore(dir, () => clock).entries()).toEqual([{ sha256: sha('hello'), size: 5, refs: [], addedAt: clock }]);
    expect(readdirSync(blobs()).sort()).toEqual([sha('hello'), 'index.json'].sort());
  });

  it('takes an empty file', () => {
    expect(store.ingest(source(''))).toEqual({ sha256: sha(''), size: 0 });
  });

  it('keeps the references of a file ingested again', () => {
    store.addRef(sha('hello'), 5, { index: 3, at: 10 });
    store.ingest(source('hello'));
    expect(store.entries()[0]?.refs).toEqual([{ index: 3, at: 10 }]);
  });

  it('refuses a missing file, naming it', () => {
    expect(() => store.ingest(join(dir, 'nope'))).toThrow(/nope.*does not exist/);
  });

  it('refuses a directory and a link to a directory', () => {
    const target = join(dir, 'sub');
    mkdirSync(target);
    const link = join(dir, 'link');
    symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
    expect(() => store.ingest(target)).toThrow(/sub.*not a regular file/);
    expect(() => store.ingest(link)).toThrow(/link.*not a regular file/);
  });

  it('refuses a file over 10 MiB and leaves nothing behind', () => {
    const file = join(dir, 'big');
    writeFileSync(file, Buffer.alloc(MAX_ATTACHMENT_BYTES + 1));
    expect(() => store.ingest(file)).toThrow(/big.*at most 10485760 bytes/);
    expect(store.entries()).toEqual([]);
  });
});

describe('BlobStore part write', () => {
  const content = 'abcdef';
  const hash = sha(content);

  it('resumes from the length of the part, then verifies', () => {
    store.addRef(hash, 6, { index: 1, at: clock });
    expect(store.partOffset(hash)).toBe(0);
    store.writeChunk(hash, 0, Buffer.from('abc'));
    const later = new BlobStore(dir, () => clock);
    expect(later.partOffset(hash)).toBe(3);
    expect(later.has(hash)).toBe(false);
    later.writeChunk(hash, 3, Buffer.from('def'));
    later.finishPart(hash);
    expect(readFileSync(later.path(hash), 'utf8')).toBe(content);
    expect(existsSync(blobs(`${hash}.part`))).toBe(false);
  });

  it('refuses a chunk at another offset and keeps the part', () => {
    store.addRef(hash, 6, { index: 1, at: clock });
    store.writeChunk(hash, 0, Buffer.from('abc'));
    expect(() => store.writeChunk(hash, 0, Buffer.from('abc'))).toThrow(/offset 0.*3 bytes/);
    expect(store.partOffset(hash)).toBe(3);
  });

  it.each([
    ['altered bytes', 'abcdeX'],
    ['too few bytes', 'abc'],
  ])('deletes the part on %s', (_what, bytes) => {
    store.addRef(hash, 6, { index: 1, at: clock });
    store.writeChunk(hash, 0, Buffer.from(bytes));
    expect(() => store.finishPart(hash)).toThrow(/does not match/);
    expect(existsSync(blobs(`${hash}.part`))).toBe(false);
    expect(store.has(hash)).toBe(false);
  });

  it('refuses more than the declared size and deletes the part', () => {
    store.addRef(hash, 6, { index: 1, at: clock });
    store.writeChunk(hash, 0, Buffer.from('abc'));
    expect(() => store.writeChunk(hash, 3, Buffer.from('defg'))).toThrow(/declared 6 bytes/);
    expect(existsSync(blobs(`${hash}.part`))).toBe(false);
  });

  it('refuses a hash that no message declared', () => {
    expect(() => store.writeChunk(hash, 0, Buffer.from('a'))).toThrow(/not in .*index\.json/);
  });

  it('refuses anything but a sha256 as a hash', () => {
    for (const call of [() => store.path('../x'), () => store.has('../x'), () => store.partOffset('../x'), () => store.addRef('../x', 1, { index: 1, at: 1 }), () => store.writeChunk('../x', 0, Buffer.from('a')), () => store.finishPart('../x')]) {
      expect(call).toThrow(/not a sha256/);
    }
  });
});

describe('BlobStore index', () => {
  it('records one reference per log index and refuses another size for the same hash', () => {
    store.addRef(sha('a'), 1, { index: 1, at: 10 });
    store.addRef(sha('a'), 1, { index: 1, at: 10 });
    store.addRef(sha('a'), 1, { index: 2, at: 20 });
    expect(store.entries()[0]?.refs).toEqual([{ index: 1, at: 10 }, { index: 2, at: 20 }]);
    expect(() => store.addRef(sha('a'), 2, { index: 3, at: 30 })).toThrow(/declared 1 bytes/);
  });

  it.each(['{', '[]', `{"${'a'.repeat(64)}":{"size":-1,"refs":[],"addedAt":1}}`, '{"../x":{"size":1,"refs":[],"addedAt":1}}'])('a corrupt index.json (%s) names the file', (text) => {
    mkdirSync(blobs(), { recursive: true });
    writeFileSync(blobs('index.json'), text);
    expect(() => store.entries()).toThrow(`${blobs('index.json')} is corrupt`);
    expect(() => store.ingest(source('x'))).toThrow(/is corrupt/);
    expect(readFileSync(blobs('index.json'), 'utf8')).toBe(text);
  });

  it.skipIf(process.platform === 'win32')('keeps the folder 0700 and the files 0600', () => {
    store.ingest(source('hello'));
    store.addRef(sha('ab'), 2, { index: 1, at: clock });
    store.writeChunk(sha('ab'), 0, Buffer.from('a'));
    expect(statSync(blobs()).mode & 0o777).toBe(0o700);
    for (const name of readdirSync(blobs())) {
      expect(statSync(blobs(name)).mode & 0o777, name).toBe(0o600);
    }
  });
});

describe('BlobStore sweep', () => {
  it('deletes the files, parts and entries of the plan and the leftovers of an interrupted ingest', () => {
    store.ingest(source('orphan'));
    store.addRef(sha('partial'), 7, { index: 1, at: clock });
    store.writeChunk(sha('partial'), 0, Buffer.from('par'));
    store.ingest(source('kept'));
    writeFileSync(blobs('.ingest-leftover'), 'x');
    clock += 31 * 86_400;
    const plan = store.sweep(sweepInput({ pinned: new Set([sha('kept')]) }));
    expect(plan.remove.map((r) => r.reason).sort()).toEqual(['age', 'orphan']);
    expect(readdirSync(blobs()).sort()).toEqual([sha('kept'), 'index.json'].sort());
    expect(store.entries().map((e) => e.sha256)).toEqual([sha('kept')]);
  });

  it('counts no room for a file of which nothing is here', () => {
    store.addRef(sha('absent'), 900, { index: 1, at: clock });
    expect(store.sweep(sweepInput({ pinned: new Set([sha('absent')]), incomingBytes: 1000 })).noRoom).toBe(false);
  });

  it('verifies a stored file again and deletes an altered one', () => {
    store.ingest(source('hello'));
    expect(store.verify(sha('hello'))).toBe('ok');
    writeFileSync(store.path(sha('hello')), 'hellO');
    expect(store.verify(sha('hello'))).toBe('altered');
    expect(store.verify(sha('hello'))).toBe('missing');
  });

  it('counts a part at its declared size', () => {
    store.addRef(sha('partial'), 900, { index: 1, at: clock });
    store.writeChunk(sha('partial'), 0, Buffer.from('par'));
    expect(store.sweep(sweepInput({ pinned: new Set([sha('partial')]), incomingBytes: 101 })).noRoom).toBe(true);
    expect(store.sweep(sweepInput({ pinned: new Set([sha('partial')]), incomingBytes: 100 })).noRoom).toBe(false);
  });
});
