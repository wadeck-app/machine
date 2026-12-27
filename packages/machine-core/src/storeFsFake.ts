import type { StoreEnv, StoreFs } from './policyGenerations.js';

// In-memory file system for the tests of the generation store: hard links with link counts, EEXIST/ENOENT like a real one, DURABILITY (an entry created in a
// directory survives `crash()` only after `syncDir`, which Windows skips), fault injection by error code and hooks that run BEFORE an operation (a hook that
// runs another writer there models a frozen process: it resumes after the others went on). Test helper, not exported from the package.

export class SimulatedCrash extends Error {
  constructor(where: string) {
    super(`simulated crash at ${where}`);
    this.name = 'SimulatedCrash';
  }
}

export type FsOp = 'join' | 'mkdirp' | 'list' | 'readFile' | 'createFileSynced' | 'writeFileAtomic' | 'link' | 'unlink' | 'mtimeMs' | 'syncDir';

interface Inode {
  content: string;
  nlink: number;
  mtimeMs: number;
}
interface Rule {
  op: FsOp;
  code: string;
  times: number;
  match?: (path: string) => boolean;
}
interface Hook {
  op: FsOp;
  fn: (path: string) => void;
  match?: (path: string) => boolean;
}

export const errno = (code: string, what: string): NodeJS.ErrnoException => {
  const e = new Error(`${code}: ${what}`) as NodeJS.ErrnoException;
  e.code = code;
  return e;
};

const dirOf = (path: string): string => path.slice(0, path.lastIndexOf('/'));
const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

export class FakeStoreFs implements StoreFs {
  readonly platform: 'posix' | 'win32';
  /** false: `link` answers `unsupportedCode`, like FAT or a share. */
  hardLinks = true;
  unsupportedCode = 'ENOSYS';
  /** Every operation as `op path`, in order. */
  readonly calls: string[] = [];
  /** Runs before EVERY operation (after hooks and rules are not consulted yet): the property test uses it to interleave other actors. */
  onOp?: (op: FsOp, path: string) => void;
  private nextInode = 1;
  private readonly inodes = new Map<number, Inode>();
  private entries = new Map<string, number>();
  private durable = new Map<string, number>();
  private readonly rules: Rule[] = [];
  private readonly hooks: Hook[] = [];

  constructor(
    private readonly nowMs: () => number,
    platform: 'posix' | 'win32' = 'posix',
  ) {
    this.platform = platform;
  }

  // --- test controls -----------------------------------------------------------------------------------------------------------------------------------

  /** A file that exists and survives a crash. */
  seed(path: string, content: string): void {
    const id = this.newInode(content);
    this.entries.set(path, id);
    this.durable.set(path, id);
  }
  /** Removes a file (durably): a scanner or a person deleting it. */
  remove(path: string): void {
    this.entries.delete(path);
    this.durable.delete(path);
  }
  exists(path: string): boolean {
    return this.entries.has(path);
  }
  read(path: string): string {
    const id = this.entries.get(path);
    if (id === undefined) {
      throw errno('ENOENT', path);
    }
    return (this.inodes.get(id) as Inode).content;
  }
  nlink(path: string): number {
    const id = this.entries.get(path);
    if (id === undefined) {
      throw errno('ENOENT', path);
    }
    return (this.inodes.get(id) as Inode).nlink;
  }
  names(dir: string): string[] {
    return [...this.entries.keys()].filter((p) => dirOf(p) === dir).map(nameOf);
  }
  setMtime(path: string, ms: number): void {
    const id = this.entries.get(path);
    if (id === undefined) {
      throw errno('ENOENT', path);
    }
    (this.inodes.get(id) as Inode).mtimeMs = ms;
  }
  /** Power cut: only what was durable remains (entries of directories never synced are lost; file data was flushed by `createFileSynced`). */
  crash(): void {
    this.entries = new Map(this.durable);
  }
  /** The next `times` calls of `op` (whose path matches) fail with `code`. */
  fail(op: FsOp, code: string, options: { times?: number; match?: (path: string) => boolean } = {}): void {
    this.rules.push({ op, code, times: options.times ?? 1, ...(options.match === undefined ? {} : { match: options.match }) });
  }
  /** `fn` runs ONCE, just before the next matching `op`, then is removed (it may call other writers, delete files, or throw `SimulatedCrash`). */
  before(op: FsOp, fn: (path: string) => void, match?: (path: string) => boolean): void {
    this.hooks.push({ op, fn, ...(match === undefined ? {} : { match }) });
  }

  // --- StoreFs -----------------------------------------------------------------------------------------------------------------------------------------

  join(dir: string, name: string): string {
    return `${dir}/${name}`;
  }
  mkdirp(dir: string): void {
    this.enter('mkdirp', dir);
  }
  list(dir: string): string[] {
    this.enter('list', dir);
    return this.names(dir);
  }
  readFile(path: string): string {
    this.enter('readFile', path);
    return this.read(path);
  }
  createFileSynced(path: string, content: string): void {
    this.enter('createFileSynced', path);
    if (this.entries.has(path)) {
      throw errno('EEXIST', path);
    }
    this.entries.set(path, this.newInode(content));
  }
  writeFileAtomic(path: string, content: string): void {
    this.enter('writeFileAtomic', path);
    const id = this.newInode(content);
    this.entries.set(path, id);
    this.durable.set(path, id);
  }
  link(existing: string, target: string): void {
    this.enter('link', target);
    if (!this.hardLinks) {
      throw errno(this.unsupportedCode, `link ${target}`);
    }
    const id = this.entries.get(existing);
    if (id === undefined) {
      throw errno('ENOENT', existing);
    }
    if (this.entries.has(target)) {
      throw errno('EEXIST', target);
    }
    this.entries.set(target, id);
    (this.inodes.get(id) as Inode).nlink++;
  }
  unlink(path: string): void {
    this.enter('unlink', path);
    const id = this.entries.get(path);
    if (id === undefined) {
      throw errno('ENOENT', path);
    }
    this.entries.delete(path);
    (this.inodes.get(id) as Inode).nlink--;
  }
  mtimeMs(path: string): number {
    this.enter('mtimeMs', path);
    const id = this.entries.get(path);
    if (id === undefined) {
      throw errno('ENOENT', path);
    }
    return (this.inodes.get(id) as Inode).mtimeMs;
  }
  syncDir(dir: string): 'synced' | 'skipped' {
    this.enter('syncDir', dir);
    if (this.platform === 'win32') {
      return 'skipped';
    }
    for (const p of [...this.durable.keys()]) if (dirOf(p) === dir) {
      this.durable.delete(p);
    }
    for (const [p, id] of this.entries) if (dirOf(p) === dir) {
      this.durable.set(p, id);
    }
    return 'synced';
  }

  private newInode(content: string): number {
    const id = this.nextInode++;
    this.inodes.set(id, { content, nlink: 1, mtimeMs: this.nowMs() });
    return id;
  }

  private enter(op: FsOp, path: string): void {
    this.calls.push(`${op} ${path}`);
    this.onOp?.(op, path);
    const hook = this.hooks.findIndex((h) => h.op === op && (h.match === undefined || h.match(path)));
    if (hook >= 0) {
      const [h] = this.hooks.splice(hook, 1);
      (h as Hook).fn(path);
    }
    const rule = this.rules.find((r) => r.op === op && r.times > 0 && (r.match === undefined || r.match(path)));
    if (rule !== undefined) {
      rule.times--;
      throw errno(rule.code, `${op} ${path}`);
    }
  }
}

export interface FakeEnv extends StoreEnv {
  readonly sleeps: number[];
  readonly clock: { ms: number };
}

/** `prefix` makes temp names distinct per writer; `clock` is shared so that sleeping advances the time seen by every writer. */
export function fakeEnv(prefix = 'w', clock: { ms: number } = { ms: 1_000_000 }): FakeEnv {
  let n = 0;
  const sleeps: number[] = [];
  return {
    sleeps,
    clock,
    nowMs: () => clock.ms,
    unique: () => `${prefix}${++n}`,
    sleep: (ms) => {
      sleeps.push(ms);
      clock.ms += ms;
    },
  };
}
