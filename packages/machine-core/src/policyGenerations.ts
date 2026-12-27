import { createHash } from 'node:crypto';

// Generation files of the policy store and their commit protocol (policy-deltas-candidate.md 2.5, 2.7, 12). The file system is INJECTED (`StoreFs`): this module
// does no I/O of its own, so every crash, race and error code of the protocol is testable with a fake. The real adapter lives in machine-cli (`storeFs.ts`).
//
// A generation is `policy-store.<gen>.json`, IMMUTABLE once published. It is published by an EXCLUSIVE hard link of a fully written temp file: the link fails
// with EEXIST when anyone else already published that number, which is the compare-and-set. No lock is taken.

export const GENERATION_SCHEMA = 1;
export const GENERATION_PATTERN = /^policy-store\.(\d{10})\.json$/;
export const TEMP_PREFIX = 'policy-store.tmp.';
export const PROBE_PREFIX = 'policy-store.probe.';
/** A temp or probe file younger than this may belong to a live writer and is never swept. */
export const TEMP_MAX_AGE_MS = 10 * 60 * 1000;
/** Generations kept by the garbage collection (the highest and the two before it). */
export const KEEP_GENERATIONS = 3;
/** The loader lists again at most this many times when a file vanishes between the listing and the open (a concurrent collection). */
export const LOAD_RELISTS = 5;
/** A commit that lost its race (or lost its temp) this many times in a row stops: `store-busy`. */
export const COMMIT_ATTEMPTS = 5;
/** Bounded back-off for the access-denied family: attempts, first delay, largest delay. */
export const TRANSIENT_ATTEMPTS = 10;
export const TRANSIENT_FIRST_MS = 20;
export const TRANSIENT_MAX_MS = 200;
export const PROBE_GAP_MS = 1000;

export interface StoreFs {
  /** Joins a directory and a name with the separator of the platform. */
  join(dir: string, name: string): string;
  mkdirp(dir: string): void;
  /** Names (not paths) in the directory, any order. ENOENT when the directory does not exist. */
  list(dir: string): string[];
  /** UTF-8 content. ENOENT when absent. */
  readFile(path: string): string;
  /** Creates the file EXCLUSIVELY (EEXIST when present), writes it and flushes its data to the disk (fsync). */
  createFileSynced(path: string, content: string): void;
  /** Replaces the file atomically (temp and rename, directory synced where the platform allows). */
  writeFileAtomic(path: string, content: string): void;
  /** Hard link: `target` becomes a second name of `existing`; EEXIST when `target` exists. */
  link(existing: string, target: string): void;
  unlink(path: string): void;
  mtimeMs(path: string): number;
  /** fsync of the directory so that a new entry survives a power cut. `skipped` where the platform cannot do it (Windows). */
  syncDir(dir: string): 'synced' | 'skipped';
}

export interface StoreEnv {
  nowMs(): number;
  /** A name part unique per call AND per process (not just the pid: the daemon and the CLI can share one). */
  unique(): string;
  /** Blocking sleep (the back-off is short and bounded). */
  sleep(ms: number): void;
}

export type StoreErrorCode = 'store-busy' | 'store-unsupported' | 'store-transient' | 'store-io' | 'store-mirror';

/** Every error of the store names the cause and the fix; `code` is what a caller maps to a deferred reason. */
export class StoreError extends Error {
  constructor(
    readonly code: StoreErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'StoreError';
  }
}

const codeOf = (e: unknown): string => (typeof e === 'object' && e !== null && typeof (e as { code?: unknown }).code === 'string' ? (e as { code: string }).code : '');
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/**
 * Error code table (2.5). EEXIST = lost the race. ENOENT at link = the temp vanished (a sweep): restart. TRANSIENT = a scanner or a delete-pending file answers
 * access-denied: retried with back-off, NEVER `store-unsupported`. EPERM is ambiguous (access denied, or no hard links): the probe decides. UNSUPPORTED = the
 * file system cannot link. ENOTSUP and EOPNOTSUPP are the same errno on Linux and distinct names in Node. Any other code is loud `store-io`.
 */
export const TRANSIENT_CODES: ReadonlySet<string> = new Set(['EPERM', 'EACCES', 'EBUSY']);
export const UNSUPPORTED_CODES: ReadonlySet<string> = new Set(['ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV']);

export const generationName = (gen: number): string => `policy-store.${String(gen).padStart(10, '0')}.json`;

export interface GenerationHeader {
  schema: number;
  gen: number;
  version: number;
  highestSeen: number;
}
/** What a generation file holds: the header plus the store content (base, ops, covered, ...: `OpStore` and the logs, package 3). */
export type GenerationRecord = GenerationHeader & Record<string, unknown>;
/** What a writer computes: the record without `schema` and `gen`, which the commit sets. */
export type GenerationBody = { version: number; highestSeen: number } & Record<string, unknown>;

export type LoadedGeneration =
  | { state: 'none'; highestGen: 0 }
  | { state: 'ok'; highestGen: number; gen: number; file: string; digest: string; record: GenerationRecord }
  | { state: 'damaged'; highestGen: number; gen: number; file: string; fileDigest: string; cause: 'unparseable' | 'bad-shape' | 'newer-schema'; message: string };

const dirMissing = (e: unknown): boolean => codeOf(e) === 'ENOENT';

function generationsIn(names: string[]): number[] {
  const gens: number[] = [];
  for (const name of names) {
    const m = GENERATION_PATTERN.exec(name);
    if (m) {
      gens.push(Number.parseInt(m[1] as string, 10));
    }
  }
  return gens.sort((a, b) => a - b);
}

export interface RetryOptions {
  transientAttempts?: number;
}

/** Runs `fn`; the access-denied family is retried with a bounded back-off, then fails loudly naming file and code. Any other error is the caller's. */
function retryTransient<T>(env: StoreEnv, what: string, file: string, fn: () => T, options: RetryOptions = {}): T {
  const attempts = options.transientAttempts ?? TRANSIENT_ATTEMPTS;
  let delay = TRANSIENT_FIRST_MS;
  for (let attempt = 1; ; attempt++) {
    try {
      return fn();
    } catch (e) {
      const code = codeOf(e);
      if (!TRANSIENT_CODES.has(code)) {
        throw e;
      }
      if (attempt >= attempts) {
        throw transientError(what, file, code, attempts);
      }
      env.sleep(delay);
      delay = Math.min(TRANSIENT_MAX_MS, delay * 2);
    }
  }
}

const transientError = (what: string, file: string, code: string, attempts: number): StoreError =>
  new StoreError('store-transient', `policy store: ${what} on ${file} kept failing with ${code} after ${attempts} attempts: another process holds it (a virus scanner, a backup tool, an editor): close it or exclude this folder from the scanner, then run the command again`);

// An error WITHOUT an errno code is not a file system answer (a bug, an injected crash): it passes through unchanged instead of being dressed up as an I/O error.
const ioError = (what: string, file: string, e: unknown): Error =>
  codeOf(e) === ''
    ? e instanceof Error
      ? e
      : new Error(String(e))
    : new StoreError('store-io', `policy store: ${what} on ${file} failed (${codeOf(e) || 'no code'}: ${messageOf(e)}): check the disk, the permissions and the free space of that folder, then run the command again`);

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Loader

/**
 * The newest generation: the highest file matching EXACTLY `policy-store.<10 digits>.json` (the reset file, archives, temps and probes never match). It never
 * falls back to a lower generation (that would drop the restrictions the damaged one added): an unreadable highest is `damaged`. A file that vanishes between
 * the listing and the open (a concurrent garbage collection) makes it list again (at most `LOAD_RELISTS` times); that is never `none` or `damaged`.
 */
export function loadNewestGeneration(fs: StoreFs, env: StoreEnv, dir: string, options: RetryOptions = {}): LoadedGeneration {
  for (let relist = 0; relist < LOAD_RELISTS; relist++) {
    let names: string[];
    try {
      names = fs.list(dir);
    } catch (e) {
      if (dirMissing(e)) {
        return { state: 'none', highestGen: 0 };
      }
      throw ioError('listing', dir, e);
    }
    const gens = generationsIn(names);
    const top = gens[gens.length - 1];
    if (top === undefined) {
      return { state: 'none', highestGen: 0 };
    }
    const file = fs.join(dir, generationName(top));
    let text: string;
    try {
      text = retryTransient(env, 'reading the newest generation', file, () => fs.readFile(file), options);
    } catch (e) {
      if (codeOf(e) === 'ENOENT') {
        continue;
      }
      if (e instanceof StoreError) {
        throw e;
      }
      throw ioError('reading the newest generation', file, e);
    }
    return parseGeneration(text, top, file);
  }
  throw new StoreError('store-busy', `policy store: the newest generation of ${dir} kept changing while it was read (${LOAD_RELISTS} listings): another process is committing and collecting old files; run the command again`);
}

function parseGeneration(text: string, gen: number, file: string): LoadedGeneration {
  const fileDigest = sha256(text);
  const damaged = (cause: 'unparseable' | 'bad-shape' | 'newer-schema', why: string): LoadedGeneration => ({
    state: 'damaged',
    highestGen: gen,
    gen,
    file,
    fileDigest,
    cause,
    message:
      cause === 'newer-schema'
        ? `${file} was written by a newer build (${why}): update this build; until then no policy is in force and every command is refused`
        : `${file} is ${cause === 'unparseable' ? 'not valid JSON' : 'not a policy store generation'} (${why}): no policy is in force and every command is refused; ask this machine for a reset token (machine admin policy refresh <machine>) and sign a reset policy`,
  });
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    return damaged('unparseable', messageOf(e));
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return damaged('bad-shape', 'the content is not an object');
  }
  const rec = parsed as Record<string, unknown>;
  if (typeof rec.schema === 'number' && rec.schema > GENERATION_SCHEMA) {
    return damaged('newer-schema', `schema ${rec.schema}, this build reads schema ${GENERATION_SCHEMA}`);
  }
  if (rec.schema !== GENERATION_SCHEMA) {
    return damaged('bad-shape', 'schema is not 1');
  }
  if (rec.gen !== gen) {
    return damaged('bad-shape', `the file name says generation ${gen}, the content says ${String(rec.gen)}`);
  }
  for (const key of ['version', 'highestSeen'] as const) {
    const value = rec[key];
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
      return damaged('bad-shape', `${key} is not a non-negative integer`);
    }
  }
  return { state: 'ok', highestGen: gen, gen, file, digest: fileDigest, record: rec as GenerationRecord };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Mirror (`policy-state.json`): monotonic, written AFTER the commit, `gen` tolerated absent

export interface MirrorValue {
  v: 1;
  version: number;
  highestSeen: number;
  /** The highest generation committed. Absent when an old build rewrote the file: no check then. */
  gen?: number;
}

const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;

/** null when the file is absent. A file that is there but invalid throws: it protects against installing an older policy, so it is never overwritten silently. */
export function readMirror(fs: StoreFs, file: string): MirrorValue | null {
  let text: string;
  try {
    text = fs.readFile(file);
  } catch (e) {
    if (codeOf(e) === 'ENOENT') {
      return null;
    }
    throw ioError('reading the mirror', file, e);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    raw = undefined;
  }
  const r = raw as Record<string, unknown> | undefined;
  if (typeof r !== 'object' || r === null || r.v !== 1 || !isCount(r.version) || !isCount(r.highestSeen) || (r.gen !== undefined && !isCount(r.gen))) {
    throw new StoreError('store-mirror', `${file} is corrupt or invalid (unexpected shape): it protects against installing an older policy: delete it only if you accept that an older policy could be installed again`);
  }
  return { v: 1, version: r.version, highestSeen: r.highestSeen, ...(r.gen === undefined ? {} : { gen: r.gen }) };
}

/**
 * Writes the mirror as the MAX of each field of the existing file and the new values (a frozen writer that resumes can never lower it). Not a compare-and-set:
 * two processes writing it together may leave a lower value; the floor is the max with the store, so enforcement is unaffected (2.5).
 */
export function writeMirrorMax(fs: StoreFs, env: StoreEnv, file: string, next: { version: number; highestSeen: number; gen: number }, options: RetryOptions = {}): MirrorValue {
  const existing = readMirror(fs, file);
  const merged: MirrorValue = {
    v: 1,
    version: Math.max(existing?.version ?? 0, next.version),
    highestSeen: Math.max(existing?.highestSeen ?? 0, next.highestSeen),
    gen: Math.max(existing?.gen ?? 0, next.gen),
  };
  if (existing !== null && existing.version === merged.version && existing.highestSeen === merged.highestSeen && existing.gen === merged.gen) {
    return existing;
  }
  const text = `${JSON.stringify(merged, null, 2)}\n`;
  // The Windows retry set for the atomic write: a scanner can hold the target at the rename (EPERM, EACCES, EBUSY).
  retryTransient(env, 'writing the mirror', file, () => fs.writeFileAtomic(file, text), options);
  return merged;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Health: rolled back, missing

export type StoreHealth =
  | { status: 'ok' }
  /** No generation, no old-name policy, mirror version 0 (or no mirror): a target that never had a policy (2.10). */
  | { status: 'fresh' }
  /** No generation but an old-name policy file: the layout of a target that never admitted an op (package 3 reads it). */
  | { status: 'legacy' }
  | { status: 'missing'; floor: number; message: string }
  | { status: 'rolled-back'; reason: 'generation' | 'version'; floor: number; message: string }
  | { status: 'damaged'; message: string };

/**
 * Compares what the loader found with the mirror (2.5). `store-rolled-back`: the newest generation is below the mirror's `gen`, or the effective base version is
 * below the mirror's `version` (a deleted top generation, a restore, a quarantine, a power cut on Windows). An absent mirror `gen` means no generation check.
 * The check can only miss when the mirror lags, never invent a loss. `effectiveVersion` is the version of the effective base (the store's, or a newer old-name base).
 */
export function assessStore(loaded: LoadedGeneration, mirror: MirrorValue | null, options: { legacyPresent?: boolean; effectiveVersion?: number } = {}): StoreHealth {
  const floor = Math.max(mirror?.version ?? 0, mirror?.highestSeen ?? 0);
  if (loaded.state === 'damaged') {
    return { status: 'damaged', message: loaded.message };
  }
  if (loaded.state === 'none') {
    if (options.legacyPresent === true) {
      return { status: 'legacy' };
    }
    if (mirror === null || mirror.version === 0) {
      return { status: 'fresh' };
    }
    return {
      status: 'missing',
      floor,
      message: `no policy store file exists but this machine applied policy version ${mirror.version}: the store was deleted (antivirus, a backup restore, a cleanup): no policy is in force and every command is refused; sign one whole policy on version ${mirror.version} (machine admin allow ..., after machine admin policy refresh <machine>) to restore it; restrictions that were retained are NOT in force`,
    };
  }
  const effective = options.effectiveVersion ?? loaded.record.version;
  if (mirror?.gen !== undefined && loaded.gen < mirror.gen) {
    return {
      status: 'rolled-back',
      reason: 'generation',
      floor,
      message: `the newest policy store file is generation ${loaded.gen} but this machine already committed generation ${mirror.gen}: a newer file was deleted or an older copy was restored (antivirus quarantine, a backup, a power cut): restrictions in the lost generations are NOT in force; sign a reset (machine admin policy refresh <machine>) or a whole policy on version ${mirror?.version ?? 0}`,
    };
  }
  if (mirror !== null && effective < mirror.version) {
    return {
      status: 'rolled-back',
      reason: 'version',
      floor,
      message: `the policy store holds version ${effective} but this machine already applied version ${mirror.version}: an older copy was restored: restrictions in the lost generations are NOT in force; sign a reset (machine admin policy refresh <machine>) or a whole policy on version ${mirror.version}`,
    };
  }
  return { status: 'ok' };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Probe

export type ProbeResult =
  | { state: 'supported' }
  | { state: 'unsupported'; code: string; message: string }
  /** Access denied, disk error: no answer about hard links. Never mapped to unsupported. */
  | { state: 'inconclusive'; code: string; message: string };

/**
 * Hard links on the file system of `dir`: creates two scratch files and links them, twice (1 s apart) when the first answer is "unsupported". Only a
 * CONSISTENT unsupported answer is `unsupported` (EPERM alone is ambiguous: a scanner answers it too). Not sticky: call it again at every start and at every op.
 */
export function probeHardLinks(fs: StoreFs, env: StoreEnv, dir: string): ProbeResult {
  const once = (): ProbeResult => {
    const id = env.unique();
    const a = fs.join(dir, `${PROBE_PREFIX}${id}.a`);
    const b = fs.join(dir, `${PROBE_PREFIX}${id}.b`);
    try {
      fs.createFileSynced(a, 'probe');
      fs.link(a, b);
      if (fs.readFile(b) !== 'probe') {
        return { state: 'unsupported', code: 'EMISMATCH', message: 'the linked file does not hold the data of its source' };
      }
      return { state: 'supported' };
    } catch (e) {
      const code = codeOf(e);
      if (UNSUPPORTED_CODES.has(code) || code === 'EPERM') {
        return { state: 'unsupported', code, message: messageOf(e) };
      }
      if (code === '') {
        throw e;
      }
      return { state: 'inconclusive', code, message: messageOf(e) };
    } finally {
      for (const p of [b, a]) {
        try {
          fs.unlink(p);
        } catch {
          // Scratch file already gone or still held: the sweep removes it after TEMP_MAX_AGE_MS.
        }
      }
    }
  };
  const first = once();
  if (first.state !== 'unsupported') {
    return first;
  }
  env.sleep(PROBE_GAP_MS);
  return once();
}

const unsupportedError = (dir: string, code: string, detail: string): StoreError =>
  new StoreError(
    'store-unsupported',
    `policy store: the file system of ${dir} cannot create hard links (${code}: ${detail}): this machine cannot hold the restriction store; send restrictions to it as whole policies (machine admin block / allow ...), or move the machine configuration folder to an NTFS, ext4, APFS or similar volume (not FAT, exFAT or a network share). It is checked again at every start and every op`,
  );

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Commit

export type CommitPlan<R> =
  | { write: GenerationBody; result: R }
  /** Nothing to write: refused, or already contained in the newest generation (idempotence after a lost race). */
  | { abort: R };

export interface CommitOptions extends RetryOptions {
  dir: string;
  /** The mirror file (`policy-state.json`), written after the commit. */
  mirrorFile: string;
  maxAttempts?: number;
  /** The lowest generation number to publish (P3: a recovery from a rolled-back store must land ABOVE the generation the mirror already saw). */
  minGen?: number;
}

export type CommitResult<R> =
  | {
      status: 'committed';
      gen: number;
      digest: string;
      record: GenerationRecord;
      dirSync: 'synced' | 'skipped';
      /** `skipped` = the directory entry of this commit is not flushed (Windows): a power cut can lose it (2.7 residual). */
      mirror: { ok: true; value: MirrorValue } | { ok: false; message: string };
      attempts: number;
      result: R;
    }
  | { status: 'aborted'; attempts: number; result: R };

/**
 * The commit protocol (2.7). `compute` receives the newest generation (re-read at every attempt) and returns the next body, or an abort. IT MUST BE
 * IDEMPOTENT: after a lost race, or a read-back that finds a higher generation, it is called again on the new top and has to notice that its change is
 * already contained (an op by id, a policy equal to the base) and answer `abort`: that is a success for the caller, never a second commit.
 *
 * Steps: read newest and compute, write a temp file (unique name, fsync), exclusive link to the next number, directory sync (POSIX), read back FROM DISK
 * (the file has the digest of MY content and is the highest), then the mirror as a max. The relay acknowledgement (step 7) and the garbage collection
 * (step 8, `collectGarbage`) are the caller's, in that order. Entering store mode (no generation yet) probes hard links first.
 *
 * Errors: `StoreError` `store-busy` (lost five times: the daemon defers, the CLI says run again), `store-unsupported`, `store-transient`, `store-io`.
 */
export function commitGeneration<R>(fs: StoreFs, env: StoreEnv, options: CommitOptions, compute: (current: LoadedGeneration) => CommitPlan<R>): CommitResult<R> {
  const { dir } = options;
  const maxAttempts = options.maxAttempts ?? COMMIT_ATTEMPTS;
  fs.mkdirp(dir);
  let probed = false;
  let lastCause = 'another writer committed first';
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const current = loadNewestGeneration(fs, env, dir, options);
    if (current.state === 'none' && !probed) {
      const probe = probeHardLinks(fs, env, dir);
      if (probe.state === 'unsupported') {
        throw unsupportedError(dir, probe.code, probe.message);
      }
      if (probe.state === 'inconclusive') {
        throw new StoreError('store-transient', `policy store: could not check hard links in ${dir} (${probe.code}: ${probe.message}): check that the folder is writable and not held by a scanner, then run the command again`);
      }
      probed = true;
    }
    const plan = compute(current);
    if ('abort' in plan) {
      return { status: 'aborted', attempts: attempt, result: plan.abort };
    }

    const gen = Math.max(current.highestGen + 1, options.minGen ?? 0);
    const record: GenerationRecord = { ...plan.write, schema: GENERATION_SCHEMA, gen };
    const text = `${JSON.stringify(record)}\n`;
    const digest = sha256(text);
    const temp = fs.join(dir, `${TEMP_PREFIX}${env.unique()}`);
    const target = fs.join(dir, generationName(gen));
    try {
      retryTransient(env, 'writing a temp file', temp, () => fs.createFileSynced(temp, text), options);
    } catch (e) {
      if (e instanceof StoreError) {
        throw e;
      }
      throw ioError('writing a temp file', temp, e);
    }

    const linked = linkOrClassify(fs, env, dir, temp, target, options);
    if (linked.kind === 'lost' || linked.kind === 'temp-gone') {
      if (linked.kind === 'lost') {
        quiet(() => fs.unlink(temp));
      }
      lastCause = linked.kind === 'lost' ? `generation ${gen} was published by another writer first` : `the temp file ${temp} vanished before the link (a sweep)`;
      continue;
    }
    quiet(() => fs.unlink(temp));
    // The new directory entry is durable only after this (POSIX). Windows skips it: a power cut can lose the entry after the relay copy is gone (2.7 residual).
    const dirSync = fs.syncDir(dir);

    // Read back FROM DISK: file n+1 must be MY content, and the highest generation present.
    let onDisk: string;
    try {
      onDisk = retryTransient(env, 'reading back the new generation', target, () => fs.readFile(target), options);
    } catch (e) {
      if (codeOf(e) === 'ENOENT') {
        lastCause = `generation ${gen} disappeared right after it was published`;
        continue;
      }
      if (e instanceof StoreError) {
        throw e;
      }
      throw ioError('reading back the new generation', target, e);
    }
    if (sha256(onDisk) !== digest) {
      throw new StoreError('store-io', `policy store: ${target} does not hold the content that was just published (the disk or a scanner changed it): nothing was acknowledged; check the disk and any antivirus quarantine, then run the command again`);
    }
    let names: string[];
    try {
      names = fs.list(dir);
    } catch (e) {
      throw ioError('listing', dir, e);
    }
    const highest = generationsIn(names).pop() ?? 0;
    if (highest > gen) {
      // Another writer went on (and may have collected around this file): this file may be an orphan below the top. Never acknowledge on it; recompute on the real top.
      lastCause = `generation ${gen} is no longer the highest (${highest} exists)`;
      continue;
    }

    let mirror: { ok: true; value: MirrorValue } | { ok: false; message: string };
    try {
      mirror = { ok: true, value: writeMirrorMax(fs, env, options.mirrorFile, { version: plan.write.version, highestSeen: plan.write.highestSeen, gen }, options) };
    } catch (e) {
      // The store is committed and authoritative; a lagging mirror only matters to a stale old build. Loud, not fatal.
      mirror = { ok: false, message: `${messageOf(e)} (the policy store is committed; an older build will not see the new floor until the mirror is written: run the command again or fix the file)` };
    }
    return { status: 'committed', gen, digest, record, dirSync, mirror, attempts: attempt, result: plan.result };
  }
  throw new StoreError('store-busy', `policy store: ${maxAttempts} commits in a row did not reach the disk (${lastCause}): another process keeps writing the store of ${dir}; wait a few seconds and run the command again`);
}

function quiet(fn: () => void): void {
  try {
    fn();
  } catch {
    // Left for the sweep (TEMP_MAX_AGE_MS): a temp never matches the generation pattern, so it is invisible to the loader.
  }
}

type LinkOutcome = { kind: 'linked' } | { kind: 'lost' } | { kind: 'temp-gone' };

function linkOrClassify(fs: StoreFs, env: StoreEnv, dir: string, temp: string, target: string, options: RetryOptions): LinkOutcome {
  const attempts = options.transientAttempts ?? TRANSIENT_ATTEMPTS;
  let delay = TRANSIENT_FIRST_MS;
  let probedAmbiguous = false;
  for (let attempt = 1; ; attempt++) {
    try {
      fs.link(temp, target);
      return { kind: 'linked' };
    } catch (e) {
      const code = codeOf(e);
      if (code === '') {
        throw e;
      }
      if (code === 'EEXIST') {
        return { kind: 'lost' };
      }
      if (code === 'ENOENT') {
        return { kind: 'temp-gone' };
      }
      if (UNSUPPORTED_CODES.has(code)) {
        quiet(() => fs.unlink(temp));
        throw unsupportedError(dir, code, messageOf(e));
      }
      if (!TRANSIENT_CODES.has(code)) {
        quiet(() => fs.unlink(temp));
        throw ioError('linking the new generation', target, e);
      }
      if (code === 'EPERM' && !probedAmbiguous) {
        probedAmbiguous = true;
        const probe = probeHardLinks(fs, env, dir);
        if (probe.state === 'unsupported') {
          quiet(() => fs.unlink(temp));
          throw unsupportedError(dir, probe.code, probe.message);
        }
      }
      if (attempt >= attempts) {
        quiet(() => fs.unlink(temp));
        throw transientError('linking the new generation', target, code, attempts);
      }
      env.sleep(delay);
      delay = Math.min(TRANSIENT_MAX_MS, delay * 2);
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Garbage collection and stale-temp sweep

export interface GarbageResult {
  deletedGenerations: string[];
  sweptTemps: string[];
  /** Files that could not be removed (held by a scanner): never fatal, reported so the caller can warn. */
  failed: { name: string; code: string }[];
}

/**
 * Step 8: deletes generations below the `keep` newest (never the highest) and temp or probe files older than `TEMP_MAX_AGE_MS`. A file that is already gone
 * (ENOENT: another collector, or a live writer's temp swept: it restarts at the link) is not an error. Only exact names are touched: the reset file and
 * archives never match.
 */
export function collectGarbage(fs: StoreFs, env: StoreEnv, dir: string, keep: number = KEEP_GENERATIONS): GarbageResult {
  const result: GarbageResult = { deletedGenerations: [], sweptTemps: [], failed: [] };
  let names: string[];
  try {
    names = fs.list(dir);
  } catch (e) {
    if (dirMissing(e)) {
      return result;
    }
    throw ioError('listing', dir, e);
  }
  const gens = generationsIn(names);
  const keepCount = Math.max(1, keep);
  for (const gen of gens.slice(0, Math.max(0, gens.length - keepCount))) {
    const name = generationName(gen);
    try {
      fs.unlink(fs.join(dir, name));
      result.deletedGenerations.push(name);
    } catch (e) {
      if (codeOf(e) !== 'ENOENT') {
        result.failed.push({ name, code: codeOf(e) });
      }
    }
  }
  const now = env.nowMs();
  for (const name of names) {
    if (!name.startsWith(TEMP_PREFIX) && !name.startsWith(PROBE_PREFIX)) {
      continue;
    }
    const path = fs.join(dir, name);
    try {
      if (now - fs.mtimeMs(path) <= TEMP_MAX_AGE_MS) {
        continue;
      }
      fs.unlink(path);
      result.sweptTemps.push(name);
    } catch (e) {
      if (codeOf(e) !== 'ENOENT') {
        result.failed.push({ name, code: codeOf(e) });
      }
    }
  }
  return result;
}
