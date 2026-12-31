import { createHash, randomBytes } from 'node:crypto';
import { closeSync, existsSync, fstatSync, fsyncSync,mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { type FileRef, isRecord, isSha256, MAX_ATTACHMENT_BYTES, type PurgeInput, purgePlan, type PurgePlan, type StoredFile } from '@wadeck-app/machine-core';
import { renameWithRetry, withFileLock, writeFileAtomic } from '../fsutil.js';

// The attachment store <configDir>/blobs/ (attachments.md section 6): <sha256> (complete and verified), <sha256>.part, and index.json
// {sha256: {size, refs: [{index, at}], addedAt}}. A path is only ever built from a validated sha256. The rules (what to delete) are in machine-core.

export class BlobError extends Error {}

interface Entry {
  size: number;
  refs: FileRef[];
  addedAt: number;
}

const CHUNK = 64 * 1024;
const TEMP_PREFIX = '.ingest-';

const isCount = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0;

function parseIndex(raw: unknown): Map<string, Entry> {
  if (!isRecord(raw)) {
    throw new Error('not an object');
  }
  return new Map(
    Object.entries(raw).map(([sha256, e]) => {
      if (!isSha256(sha256) || !isRecord(e) || !isCount(e['size']) || !isCount(e['addedAt']) || !Array.isArray(e['refs'])) {
        throw new Error(`entry "${sha256}" is not sha256: {size, refs, addedAt}`);
      }
      if (!(e['refs'] as unknown[]).every((r) => isRecord(r) && isCount(r['index']) && isCount(r['at']))) {
        throw new Error(`a ref of "${sha256}" is not {index, at}`);
      }
      return [sha256, e as unknown as Entry];
    }),
  );
}

function writeAll(fd: number, data: Uint8Array): void {
  let written = 0;
  while (written < data.length) written += writeSync(fd, data, written);
}

export class BlobStore {
  private readonly dir: string;
  private readonly indexFile: string;

  /** `now` in unix seconds, as the `at` of the log commands. */
  constructor(
    configDir: string,
    private readonly now: () => number,
  ) {
    this.dir = join(configDir, 'blobs');
    this.indexFile = join(this.dir, 'index.json');
  }

  /** Where the file of this hash is once complete. */
  path(sha256: string): string {
    if (!isSha256(sha256)) {
      throw new BlobError(`${JSON.stringify(sha256)} is not a sha256 (64 lowercase hex): no path of the attachment store is built from it`);
    }
    return join(this.dir, sha256);
  }

  private partPath(sha256: string): string {
    return `${this.path(sha256)}.part`;
  }

  has(sha256: string): boolean {
    return existsSync(this.path(sha256));
  }

  entries(): StoredFile[] {
    return [...this.read()].map(([sha256, e]) => ({ sha256, ...e }));
  }

  private read(): Map<string, Entry> {
    if (!existsSync(this.indexFile)) {
      return new Map();
    }
    try {
      return parseIndex(JSON.parse(readFileSync(this.indexFile, 'utf8')));
    } catch (e) {
      throw new BlobError(`${this.indexFile} is corrupt or invalid (${(e as Error).message}): it lists the attachment files of this machine and the messages that need them. It is NOT replaced by an empty one. Restore it from a backup, or move the folder ${this.dir} aside once you accept to lose those files`);
    }
  }

  private write(index: Map<string, Entry>): void {
    withFileLock(this.indexFile, () => writeFileAtomic(this.indexFile, `${JSON.stringify(Object.fromEntries(index))}\n`, 0o600));
  }

  private mkdir(): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
  }

  /** Copies a regular file into the store. The caller makes room first (`sweep`), and may delete the source once this returns. */
  ingest(source: string): { sha256: string; size: number } {
    const refuse = (why: string): BlobError => new BlobError(`${source} cannot be attached: ${why}`);
    const unreadable = (e: unknown): BlobError =>
      refuse((e as NodeJS.ErrnoException).code === 'ENOENT' ? 'it does not exist, check the path' : `it cannot be read (${(e as Error).message}), check its permissions`);
    let input: number;
    try {
      // stat before open: opening a pipe would block
      if (!statSync(source).isFile()) {
        throw refuse('it is not a regular file, give the path of a file');
      }
      input = openSync(source, 'r');
    } catch (e) {
      throw e instanceof BlobError ? e : unreadable(e);
    }
    const index = this.read();
    this.mkdir();
    const temp = join(this.dir, `${TEMP_PREFIX}${randomBytes(8).toString('hex')}`);
    const hash = createHash('sha256');
    const buffer = Buffer.alloc(CHUNK);
    let size = 0;
    try {
      const output = openSync(temp, 'w', 0o600);
      try {
        for (;;) {
          let count: number;
          try {
            count = readSync(input, buffer, 0, CHUNK, null);
          } catch (e) {
            throw unreadable(e);
          }
          if (count === 0) {
            break;
          }
          size += count;
          // checked while copying: the file may grow under us
          if (size > MAX_ATTACHMENT_BYTES) {
            throw refuse(`an attachment is at most ${MAX_ATTACHMENT_BYTES} bytes (10 MiB), send a smaller file`);
          }
          const data = buffer.subarray(0, count);
          hash.update(data);
          writeAll(output, data);
        }
        fsyncSync(output);
      } finally {
        closeSync(output);
      }
      const sha256 = hash.digest('hex');
      index.set(sha256, { size, refs: index.get(sha256)?.refs ?? [], addedAt: this.now() });
      // the entry first: a file without entry would never be purged
      this.write(index);
      renameWithRetry(temp, this.path(sha256));
      return { sha256, size };
    } finally {
      closeSync(input);
      rmSync(temp, { force: true });
    }
  }

  /** Records that the message at `ref.index` needs this file, present or not. */
  addRef(sha256: string, size: number, ref: FileRef): void {
    this.path(sha256);
    const index = this.read();
    const entry = index.get(sha256) ?? { size, refs: [], addedAt: this.now() };
    if (entry.size !== size) {
      throw new BlobError(`attachment ${sha256} is declared ${size} bytes by message ${ref.index}, but ${this.indexFile} has it declared ${entry.size} bytes: the sender of one of them is wrong, send the message again with the file`);
    }
    if (!entry.refs.some((r) => r.index === ref.index)) {
      entry.refs.push({ index: ref.index, at: ref.at });
    }
    index.set(sha256, entry);
    this.mkdir();
    this.write(index);
  }

  /** Up to `length` bytes of a file this machine holds complete and lists in its index; undefined otherwise. What a peer may read. */
  readChunk(sha256: string, offset: number, length: number): { size: number; data: Buffer } | undefined {
    const file = this.path(sha256);
    if (!this.read().has(sha256) || !existsSync(file)) {
      return undefined;
    }
    const fd = openSync(file, 'r');
    try {
      const size = fstatSync(fd).size;
      const data = Buffer.alloc(Math.min(length, Math.max(0, size - offset)));
      let done = 0;
      while (done < data.length) {
        const count = readSync(fd, data, done, data.length - done, offset + done);
        if (count === 0) {
          throw new BlobError(`${file} ended before its size of ${size} bytes: it is being changed by another program`);
        }
        done += count;
      }
      return { size, data };
    } finally {
      closeSync(fd);
    }
  }

  /** Throws away what was received of a file whose holder turned out to be wrong. */
  dropPart(sha256: string): void {
    rmSync(this.partPath(sha256), { force: true });
  }

  /** Bytes already received: where a fetch resumes. */
  partOffset(sha256: string): number {
    const part = this.partPath(sha256);
    return existsSync(part) ? statSync(part).size : 0;
  }

  private declaredSize(sha256: string): number {
    const entry = this.read().get(sha256);
    if (entry === undefined) {
      throw new BlobError(`attachment ${sha256} is not in ${this.indexFile}: no message of this machine declares it, so nothing is written`);
    }
    return entry.size;
  }

  writeChunk(sha256: string, offset: number, data: Uint8Array): void {
    const part = this.partPath(sha256);
    const declared = this.declaredSize(sha256);
    const length = this.partOffset(sha256);
    if (offset !== length) {
      throw new BlobError(`chunk of ${sha256} at offset ${offset} refused: ${part} holds ${length} bytes, ask again from there`);
    }
    if (offset + data.length > declared) {
      rmSync(part, { force: true });
      throw new BlobError(`${sha256} received more than the declared ${declared} bytes: the part was deleted, fetch it from another machine`);
    }
    this.mkdir();
    const fd = openSync(part, 'a', 0o600);
    try {
      writeAll(fd, data);
    } finally {
      closeSync(fd);
    }
  }

  /** Makes the part the file of this hash, if its size and content are the declared ones; deletes it otherwise. */
  finishPart(sha256: string): void {
    const part = this.partPath(sha256);
    const declared = this.declaredSize(sha256);
    if (!existsSync(part)) {
      throw new BlobError(`${part} does not exist: nothing was received for ${sha256}`);
    }
    const data = readFileSync(part);
    if (data.length !== declared || createHash('sha256').update(data).digest('hex') !== sha256) {
      rmSync(part, { force: true });
      throw new BlobError(`${part} (${data.length} bytes) does not match the declared ${declared} bytes of sha256 ${sha256}: the part was deleted, fetch it from another machine`);
    }
    renameWithRetry(part, this.path(sha256));
  }

  /** Hashes a complete file again; an altered one is deleted, so that it is fetched again. */
  verify(sha256: string): 'ok' | 'missing' | 'altered' {
    const file = this.path(sha256);
    if (!existsSync(file)) {
      return 'missing';
    }
    if (createHash('sha256').update(readFileSync(file)).digest('hex') === sha256) {
      return 'ok';
    }
    rmSync(file, { force: true });
    return 'altered';
  }

  /** Applies the purge rules (machine-core `purgePlan`) and removes what an interrupted ingest left. */
  sweep(input: Omit<PurgeInput, 'files' | 'now'>): PurgePlan {
    const index = this.read();
    // every ingest is synchronous in the one daemon: a temp file seen here was left by a crash
    for (const name of existsSync(this.dir) ? readdirSync(this.dir) : []) {
      if (name.startsWith(TEMP_PREFIX)) {
        rmSync(join(this.dir, name), { force: true });
      }
    }
    // a file of which nothing is here takes no room: only complete files and parts (at their declared size) count
    const size = (sha256: string, declared: number): number => (existsSync(this.path(sha256)) || existsSync(this.partPath(sha256)) ? declared : 0);
    const plan = purgePlan({ ...input, files: [...index].map(([sha256, e]) => ({ sha256, ...e, size: size(sha256, e.size) })), now: this.now() });
    for (const { sha256 } of plan.remove) {
      // the files before the entry: after a crash an entry without file is purged again, a file without entry never
      rmSync(this.path(sha256), { force: true });
      rmSync(this.partPath(sha256), { force: true });
      index.delete(sha256);
    }
    if (plan.remove.length > 0) {
      this.write(index);
    }
    return plan;
  }
}
