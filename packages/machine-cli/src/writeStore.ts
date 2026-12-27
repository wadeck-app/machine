import { createHash } from 'node:crypto';
import { StoreError, probeHardLinks, type StoreEnv, type StoreFs } from '@wadeck-app/machine-core';

// Per-key store of the convergent policy model (convergent-policy-model.md 2, 6, 7, 9): the winning write of every key plus the tombstones of the last R days.
// It MIMICS the generation store of the policy (policyStore.ts, machine-core policyGenerations.ts): immutable generation files published by an EXCLUSIVE hard link
// of a fully written temp file (the link is the compare-and-set, no lock), a read-back from disk, a mirror file written apart AFTER the commit, an injected file
// system. It does NOT import convergentFold.ts: the store is generic over an opaque write `W` and a `WriteCodec<W>` that the fold's module will implement; the
// store only needs a key, a kind, a timestamp, a total order and a JSON form. No policy knowledge, no signature check here: `codec.decode` is where a caller
// verifies signatures (a write that does not verify makes the file unverifiable, which refuses everything).
//
// Files, all in `ctx.dir` and none of them matched by the policy store's own garbage collection:
//   write-store.<10 digits>.json   generation, immutable once published
//   write-store.tmp.<unique>       temp of a commit in flight
//   write-state.json               mirror: highest generation, highest `at` and digest of the newest generation, kept apart

/** R of the spec (6): WMAX 30 days + 5 min of skew and margin, rounded up to 31 days. Seconds. */
export const RETENTION_SECONDS = 31 * 24 * 3600;
/**
 * Hard byte cap of the generation file. A write is a key (shell + expanded command, a few hundred bytes) plus a payload and an id, about 0.3 to 1 KiB; 4096 keys
 * of 1 KiB are 4 MiB, so the two caps meet: a store at the key cap with ordinary writes is at the byte cap, and a few huge keys cannot get past the byte cap
 * first. 4 MiB is one synchronous read and parse per command check (a few ms) and still small beside a document (64 KiB budget). Nothing bounded the bytes before.
 */
export const WRITE_STORE_MAX_BYTES = 4 * 1024 * 1024;
/** Same number as the covered ids of the policy store (COVERED_CAP): a key is never forgotten while it wins, so the count is what grows. */
export const WRITE_STORE_MAX_KEYS = 4096;
/** From 75 % of a cap the store warns (the first actionable signal, long before the refusal). */
export const WRITE_STORE_WARN_RATIO = 0.75;

export const WRITE_STORE_SCHEMA = 1;
export const WRITE_STORE_MIRROR_NAME = 'write-state.json';
const GENERATION_PATTERN = /^write-store\.(\d{10})\.json$/;
const TEMP_PREFIX = 'write-store.tmp.';
/** A temp younger than this may belong to a live writer and is never swept (same value as the policy store). */
const TEMP_MAX_AGE_MS = 10 * 60 * 1000;
const KEEP_GENERATIONS = 3;
const LOAD_RELISTS = 5;
const COMMIT_ATTEMPTS = 5;
const TRANSIENT_CODES: ReadonlySet<string> = new Set(['EPERM', 'EACCES', 'EBUSY']);
const UNSUPPORTED_CODES: ReadonlySet<string> = new Set(['ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV']);
const TRANSIENT_ATTEMPTS = 10;
const TRANSIENT_FIRST_MS = 20;
const TRANSIENT_MAX_MS = 200;

export const writeGenerationName = (gen: number): string => `write-store.${String(gen).padStart(10, '0')}.json`;

export type WriteKind = 'put' | 'remove';

/** What the store needs to know of an opaque write. Everything else (payload, signature, document id) stays inside `W`. */
export interface WriteCodec<W> {
  keyOf(write: W): string;
  kindOf(write: W): WriteKind;
  /** Signed timestamp, epoch seconds. */
  atOf(write: W): number;
  /** True when `a` strictly beats `b` in the total order of the model (at, restriction first, wid). Must be irreflexive. */
  beats(a: W, b: W): boolean;
  /** JSON form kept in the file. */
  encode(write: W): unknown;
  /** Inverse of `encode`; MUST throw an Error naming the problem when the value is not a verified write (the store then refuses everything). */
  decode(raw: unknown): W;
}

export interface WriteStoreCaps {
  bytes?: number;
  keys?: number;
  /** Seconds. */
  retention?: number;
}

export interface WriteStoreCtx<W> {
  fs: StoreFs;
  env: StoreEnv;
  dir: string;
  codec: WriteCodec<W>;
  /** Epoch seconds. */
  now: number;
  caps?: WriteStoreCaps;
}

const capsOf = (ctx: { caps?: WriteStoreCaps }): { bytes: number; keys: number; retention: number } => ({
  bytes: ctx.caps?.bytes ?? WRITE_STORE_MAX_BYTES,
  keys: ctx.caps?.keys ?? WRITE_STORE_MAX_KEYS,
  retention: ctx.caps?.retention ?? RETENTION_SECONDS,
});

const codeOf = (e: unknown): string => (typeof e === 'object' && e !== null && typeof (e as { code?: unknown }).code === 'string' ? (e as { code: string }).code : '');
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
const byteLength = (text: string): number => Buffer.byteLength(text, 'utf8');
const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const iso = (seconds: number): string => new Date(seconds * 1000).toISOString();
const mirrorPath = <W>(ctx: WriteStoreCtx<W>): string => ctx.fs.join(ctx.dir, WRITE_STORE_MIRROR_NAME);

// An error WITHOUT an errno code is not a file system answer (a bug, an injected crash): it passes through unchanged.
function ioError(what: string, file: string, e: unknown): Error {
  if (codeOf(e) === '') {
    return e instanceof Error ? e : new Error(String(e));
  }
  return new StoreError('store-io', `write store: ${what} on ${file} failed (${codeOf(e)}: ${messageOf(e)}): check the disk, the permissions and the free space of that folder, then run the command again`);
}

const transientError = (what: string, file: string, code: string): StoreError =>
  new StoreError('store-transient', `write store: ${what} on ${file} kept failing with ${code} after ${TRANSIENT_ATTEMPTS} attempts: another process holds it (a virus scanner, a backup tool, an editor): close it or exclude this folder from the scanner, then run the command again`);

/** The access-denied family is retried with a bounded back-off, then fails loudly naming file and code. Any other error is the caller's. */
function retryTransient<T>(env: StoreEnv, what: string, file: string, fn: () => T): T {
  let delay = TRANSIENT_FIRST_MS;
  for (let attempt = 1; ; attempt++) {
    try {
      return fn();
    } catch (e) {
      const code = codeOf(e);
      if (!TRANSIENT_CODES.has(code)) {
        throw e;
      }
      if (attempt >= TRANSIENT_ATTEMPTS) {
        throw transientError(what, file, code);
      }
      env.sleep(delay);
      delay = Math.min(TRANSIENT_MAX_MS, delay * 2);
    }
  }
}

function quiet(fn: () => void): void {
  try {
    fn();
  } catch {
    // Left for the sweep: a temp never matches the generation pattern, so it is invisible to the loader.
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Mirror

/**
 * `gen`: highest generation committed. `maxAt`: highest write timestamp ever admitted (monotone, never lowered by a prune). `digest`: sha256 of the file text of
 * generation `gen`. Written as a max after the commit, so a frozen writer that resumes can never lower it.
 */
export interface WriteMirror {
  v: 1;
  gen: number;
  maxAt: number;
  digest?: string;
}

/** null when absent. A file that is there but invalid throws `store-mirror`: it protects against a restore, so it is never overwritten silently. */
export function readWriteMirror(fs: StoreFs, file: string): WriteMirror | null {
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
  if (typeof r !== 'object' || r === null || r.v !== 1 || !isCount(r.gen) || !isCount(r.maxAt) || (r.digest !== undefined && typeof r.digest !== 'string')) {
    throw new StoreError('store-mirror', `${file} is corrupt or invalid (unexpected shape): it protects against a restored older write store: delete it only if you accept that an older state could be loaded again`);
  }
  return { v: 1, gen: r.gen, maxAt: r.maxAt, ...(r.digest === undefined ? {} : { digest: r.digest }) };
}

function writeMirrorMax<W>(ctx: WriteStoreCtx<W>, next: { gen: number; maxAt: number; digest: string }): WriteMirror {
  const file = mirrorPath(ctx);
  const existing = readWriteMirror(ctx.fs, file);
  const newest = next.gen >= (existing?.gen ?? 0);
  const digest = newest ? next.digest : existing?.digest;
  const merged: WriteMirror = { v: 1, gen: Math.max(existing?.gen ?? 0, next.gen), maxAt: Math.max(existing?.maxAt ?? 0, next.maxAt), ...(digest === undefined ? {} : { digest }) };
  if (existing !== null && existing.gen === merged.gen && existing.maxAt === merged.maxAt && existing.digest === merged.digest) {
    return existing;
  }
  const text = `${JSON.stringify(merged, null, 2)}\n`;
  retryTransient(ctx.env, 'writing the mirror', file, () => ctx.fs.writeFileAtomic(file, text));
  return merged;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Loader

interface Parsed<W> {
  maxAt: number;
  writes: Map<string, W>;
}

type Loaded<W> =
  | { state: 'none' }
  | { state: 'ok'; gen: number; file: string; digest: string; bytes: number; parsed: Parsed<W> }
  | { state: 'damaged'; gen: number; file: string; message: string };

const generationsIn = (names: string[]): number[] =>
  names
    .map((n) => GENERATION_PATTERN.exec(n))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => Number.parseInt(m[1] as string, 10))
    .sort((a, b) => a - b);

const RESTORE_HINT = (file: string, mirror: string): string =>
  `restore ${file} from a backup; or, to accept the loss, delete ${file} (and any other write-store.*.json) together with ${mirror}: the documents still inside their signed window are then replayed from the relay, but removes that were already acknowledged are NOT replayed, so those commands are allowed again`;

function damagedMessage<W>(ctx: WriteStoreCtx<W>, file: string, why: string): string {
  return `${file} ${why}: no write is in force and every command is refused until it is repaired: ${RESTORE_HINT(file, mirrorPath(ctx))}`;
}

function parseGeneration<W>(ctx: WriteStoreCtx<W>, text: string, gen: number, file: string): Loaded<W> {
  const caps = capsOf(ctx);
  const damaged = (why: string): Loaded<W> => ({ state: 'damaged', gen, file, message: damagedMessage(ctx, file, why) });
  const bytes = byteLength(text);
  // Before JSON.parse: a file this build could not have written is not parsed at all.
  if (bytes > caps.bytes) {
    return damaged(`is ${bytes} bytes, above the ${caps.bytes} byte limit of the write store (this build never writes such a file)`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return damaged(`is not valid JSON (${messageOf(e)})`);
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return damaged('is not a write store generation (the content is not an object)');
  }
  const rec = raw as Record<string, unknown>;
  if (typeof rec.schema === 'number' && rec.schema > WRITE_STORE_SCHEMA) {
    return { state: 'damaged', gen, file, message: `${file} was written by a newer build (schema ${rec.schema}, this build reads schema ${WRITE_STORE_SCHEMA}): update this build; until then no write is in force and every command is refused` };
  }
  if (rec.schema !== WRITE_STORE_SCHEMA) {
    return damaged(`has schema ${String(rec.schema)}, expected ${WRITE_STORE_SCHEMA}`);
  }
  if (rec.gen !== gen) {
    return damaged(`is named generation ${gen} but says ${String(rec.gen)}`);
  }
  if (!isCount(rec.maxAt)) {
    return damaged('has no valid maxAt (a non-negative integer)');
  }
  if (!Array.isArray(rec.writes)) {
    return damaged('has no list of writes');
  }
  if (rec.writes.length > caps.keys) {
    return damaged(`holds ${rec.writes.length} keys, above the ${caps.keys} key limit of the write store`);
  }
  const writes = new Map<string, W>();
  for (const [index, item] of rec.writes.entries()) {
    let write: W;
    try {
      write = ctx.codec.decode(item);
    } catch (e) {
      return damaged(`holds a write that does not verify (entry ${index}: ${messageOf(e)})`);
    }
    const key = ctx.codec.keyOf(write);
    if (writes.has(key)) {
      return damaged(`holds the key ${JSON.stringify(key)} twice (entry ${index})`);
    }
    writes.set(key, write);
  }
  return { state: 'ok', gen, file, digest: sha256(text), bytes, parsed: { maxAt: rec.maxAt, writes } };
}

/** The newest generation only: it never falls back to a lower one (that would drop the removes the damaged one added). Lists again when a file vanishes (a collection). */
function loadNewest<W>(ctx: WriteStoreCtx<W>): Loaded<W> {
  for (let relist = 0; relist < LOAD_RELISTS; relist++) {
    let names: string[];
    try {
      names = ctx.fs.list(ctx.dir);
    } catch (e) {
      if (codeOf(e) === 'ENOENT') {
        return { state: 'none' };
      }
      throw ioError('listing', ctx.dir, e);
    }
    const top = generationsIn(names).pop();
    if (top === undefined) {
      return { state: 'none' };
    }
    const file = ctx.fs.join(ctx.dir, writeGenerationName(top));
    let text: string;
    try {
      text = retryTransient(ctx.env, 'reading the newest generation', file, () => ctx.fs.readFile(file));
    } catch (e) {
      if (codeOf(e) === 'ENOENT') {
        continue;
      }
      if (e instanceof StoreError) {
        throw e;
      }
      throw ioError('reading the newest generation', file, e);
    }
    return parseGeneration(ctx, text, top, file);
  }
  throw new StoreError('store-busy', `write store: the newest generation of ${ctx.dir} kept changing while it was read (${LOAD_RELISTS} listings): another process is committing and collecting old files; run the command again`);
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Line: what is in force

export type WriteStoreRefusalCode = 'store-damaged' | 'store-missing' | 'store-rolled-back' | 'store-io';

/** What the pure fold receives: the winning write of every key (put or remove), sorted by key. Nothing else. */
export interface WriteState<W> {
  writes: W[];
  /** Highest timestamp ever admitted (seconds). */
  maxAt: number;
}

export type WriteStoreLine<W> =
  /** No generation file and the mirror never saw one: an empty store (nothing written yet). */
  | { kind: 'fresh'; state: WriteState<W>; gen: 0; bytes: 0; keys: 0; warnings: string[] }
  | { kind: 'ok'; state: WriteState<W>; gen: number; bytes: number; keys: number; warnings: string[] }
  | { kind: 'refused'; code: WriteStoreRefusalCode; message: string };

const emptyState = <W>(): WriteState<W> => ({ writes: [], maxAt: 0 });

function stateOf<W>(parsed: Parsed<W>): WriteState<W> {
  return { writes: [...parsed.writes.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, w]) => w), maxAt: parsed.maxAt };
}

function usageWarnings(caps: { bytes: number; keys: number }, bytes: number, keys: number, nextExpiry: string | undefined): string[] {
  const out: string[] = [];
  const fix = (what: string): string =>
    `${nextExpiry === undefined ? 'no remove is waiting to expire' : `the next remove is forgotten at ${nextExpiry}`}; a write to a key already held never needs room; new commands are refused once the limit is reached (store-full): ${what}`;
  if (bytes >= caps.bytes * WRITE_STORE_WARN_RATIO) {
    out.push(`[warn] the write store holds ${bytes} of ${caps.bytes} bytes (warning from ${Math.floor(caps.bytes * WRITE_STORE_WARN_RATIO)}): ${fix('ask the admin to sign fewer, broader commands')}`);
  }
  if (keys >= caps.keys * WRITE_STORE_WARN_RATIO) {
    out.push(`[warn] the write store holds ${keys} of ${caps.keys} keys (warning from ${Math.floor(caps.keys * WRITE_STORE_WARN_RATIO)}): ${fix('ask the admin to sign fewer, broader commands')}`);
  }
  return out;
}

function nextExpiry<W>(ctx: WriteStoreCtx<W>, parsed: Parsed<W>): string | undefined {
  const ats = [...parsed.writes.values()].filter((w) => ctx.codec.kindOf(w) === 'remove').map((w) => ctx.codec.atOf(w));
  return ats.length === 0 ? undefined : iso(Math.min(...ats) + capsOf(ctx).retention + 1);
}

function interpret<W>(ctx: WriteStoreCtx<W>, loaded: Loaded<W>, mirror: { value: WriteMirror | null; problem?: string }): WriteStoreLine<W> {
  const caps = capsOf(ctx);
  const m = mirror.value;
  if (loaded.state === 'none') {
    if (m !== null && m.gen > 0) {
      return {
        kind: 'refused',
        code: 'store-missing',
        message: `no write store file exists in ${ctx.dir} but this machine already committed generation ${m.gen}: the store was deleted or lost (antivirus, a backup restore, a cleanup, a power cut): no write is in force and every command is refused: ${RESTORE_HINT(ctx.fs.join(ctx.dir, writeGenerationName(m.gen)), mirrorPath(ctx))}`,
      };
    }
    return { kind: 'fresh', state: emptyState(), gen: 0, bytes: 0, keys: 0, warnings: mirror.problem === undefined ? [] : [`[warn] ${mirror.problem}`] };
  }
  if (loaded.state === 'damaged') {
    return { kind: 'refused', code: 'store-damaged', message: loaded.message };
  }
  if (m !== null) {
    if (loaded.gen < m.gen) {
      return {
        kind: 'refused',
        code: 'store-rolled-back',
        message: `the newest write store file is generation ${loaded.gen} (${loaded.file}) but this machine already committed generation ${m.gen}: a newer file was deleted or an older copy was restored: the removes of the lost generations are NOT in force and every command is refused: ${RESTORE_HINT(loaded.file, mirrorPath(ctx))}`,
      };
    }
    if (loaded.parsed.maxAt < m.maxAt) {
      return {
        kind: 'refused',
        code: 'store-rolled-back',
        message: `${loaded.file} knows writes up to ${iso(loaded.parsed.maxAt)} but this machine already admitted one at ${iso(m.maxAt)}: an older copy was restored: every command is refused: ${RESTORE_HINT(loaded.file, mirrorPath(ctx))}`,
      };
    }
    if (loaded.gen === m.gen && m.digest !== undefined && m.digest !== loaded.digest) {
      return { kind: 'refused', code: 'store-damaged', message: damagedMessage(ctx, loaded.file, `differs from what this machine committed as generation ${m.gen} (the content was replaced or edited)`) };
    }
  }
  const warnings = [...usageWarnings(caps, loaded.bytes, loaded.parsed.writes.size, nextExpiry(ctx, loaded.parsed))];
  if (mirror.problem !== undefined) {
    warnings.push(`[warn] ${mirror.problem}: the rollback floor of the store alone is used until it is fixed`);
  }
  return { kind: 'ok', state: stateOf(loaded.parsed), gen: loaded.gen, bytes: loaded.bytes, keys: loaded.parsed.writes.size, warnings };
}

function readMirrorSafe<W>(ctx: WriteStoreCtx<W>): { value: WriteMirror | null; problem?: string } {
  try {
    return { value: readWriteMirror(ctx.fs, mirrorPath(ctx)) };
  } catch (e) {
    return { value: null, problem: messageOf(e) };
  }
}

/** What is in force in the directory: an empty store, a healthy one, or a refusal that names cause and fix. Writes nothing. */
export function readWriteStore<W>(ctx: WriteStoreCtx<W>): WriteStoreLine<W> {
  let loaded: Loaded<W>;
  try {
    loaded = loadNewest(ctx);
  } catch (e) {
    return { kind: 'refused', code: 'store-io', message: `${messageOf(e)}: no write is in force until it is fixed` };
  }
  return interpret(ctx, loaded, readMirrorSafe(ctx));
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Pure merge

export type WriteOutcomeKind = 'won' | 'duplicate' | 'lost' | 'older-than-horizon';
export interface WriteOutcome {
  key: string;
  outcome: WriteOutcomeKind;
}

export interface MergeOptions<W> {
  /** True when a tombstone must outlive R (the legacy base layer still lists the key, spec 6). */
  keepTombstone?: (write: W) => boolean;
}

/**
 * Per-key maximum of the held writes and the incoming ones, then the time drop. A `put` older than `now - R` never changes anything; a `remove` is always merged
 * (it beats the older put it replaces) and is dropped once `now - at > R` (exactly R is kept). The input map is not modified.
 */
export function mergeWrites<W>(held: ReadonlyMap<string, W>, incoming: readonly W[], now: number, codec: WriteCodec<W>, options: MergeOptions<W> & { retention?: number } = {}): { writes: Map<string, W>; outcomes: WriteOutcome[]; dropped: string[]; changed: boolean; maxAt: number } {
  const retention = options.retention ?? RETENTION_SECONDS;
  const next = new Map(held);
  const outcomes: WriteOutcome[] = [];
  let changed = false;
  let maxAt = 0;
  for (const w of incoming) {
    const key = codec.keyOf(w);
    const at = codec.atOf(w);
    let outcome: WriteOutcomeKind;
    const existing = next.get(key);
    if (codec.kindOf(w) === 'put' && now - at > retention) {
      outcome = 'older-than-horizon';
    } else if (existing === undefined) {
      outcome = 'won';
    } else if (JSON.stringify(codec.encode(existing)) === JSON.stringify(codec.encode(w))) {
      outcome = 'duplicate';
    } else {
      outcome = codec.beats(w, existing) ? 'won' : 'lost';
    }
    if (outcome === 'won') {
      next.set(key, w);
      changed = true;
    }
    if (outcome === 'won' || outcome === 'duplicate') {
      maxAt = Math.max(maxAt, at);
    }
    outcomes.push({ key, outcome });
  }
  const dropped: string[] = [];
  for (const [key, w] of next) {
    if (codec.kindOf(w) === 'remove' && now - codec.atOf(w) > retention && options.keepTombstone?.(w) !== true) {
      next.delete(key);
      dropped.push(key);
      changed = true;
    }
  }
  return { writes: next, outcomes, dropped, changed, maxAt };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Commit

export type WriteCommitRefusalCode = WriteStoreRefusalCode | 'store-full';

export type WriteCommit =
  | {
      status: 'committed';
      gen: number;
      outcomes: WriteOutcome[];
      /** Keys whose tombstone was forgotten by this commit. */
      dropped: string[];
      bytes: number;
      keys: number;
      warnings: string[];
      /** `skipped` = the directory entry of this commit is not flushed (Windows): a power cut can lose it, the mirror then reports `store-missing` or `store-rolled-back`. */
      dirSync: 'synced' | 'skipped';
      mirror: { ok: true; value: WriteMirror } | { ok: false; message: string };
    }
  /** Nothing to change (duplicates, losers, nothing expired): no generation written. */
  | { status: 'unchanged'; outcomes: WriteOutcome[]; warnings: string[] }
  | { status: 'refused'; code: WriteCommitRefusalCode; message: string };

const fullMessage = <W>(ctx: WriteStoreCtx<W>, what: string, limit: number, current: number, wanted: number, expiry: string | undefined): string =>
  `write store full: this commit would make ${what} ${wanted} (limit ${limit}, now ${current}) in ${ctx.dir}: nothing was written and the documents stay queued (not acknowledged); ${expiry === undefined ? 'no remove is waiting to expire' : `the next remove is forgotten at ${expiry}`}: wait for that, or ask the admin to remove commands that are no longer used (a removed key frees room only once its remove is forgotten after the retention); do not delete store files by hand. Writes to keys already held are never refused for room`;

type Plan = { kind: 'refuse'; code: WriteCommitRefusalCode; message: string } | { kind: 'none'; outcomes: WriteOutcome[]; warnings: string[] } | { kind: 'write'; text: string; outcomes: WriteOutcome[]; dropped: string[]; keys: number; bytes: number; maxAt: number; warnings: string[] };

function plan<W>(ctx: WriteStoreCtx<W>, current: Loaded<W>, incoming: readonly W[], options: MergeOptions<W>): Plan {
  const caps = capsOf(ctx);
  const line = interpret(ctx, current, readMirrorSafe(ctx));
  if (line.kind === 'refused') {
    return { kind: 'refuse', code: line.code, message: line.message };
  }
  const held = current.state === 'ok' ? current.parsed : { maxAt: 0, writes: new Map<string, W>() };
  const merged = mergeWrites(held.writes, incoming, ctx.now, ctx.codec, { ...options, retention: caps.retention });
  if (!merged.changed) {
    return { kind: 'none', outcomes: merged.outcomes, warnings: line.warnings };
  }
  const keys = merged.writes.size;
  const currentBytes = current.state === 'ok' ? current.bytes : 0;
  const maxAt = Math.max(held.maxAt, merged.maxAt);
  const gen = (current.state === 'ok' ? current.gen : 0) + 1;
  const sorted = [...merged.writes.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, w]) => ctx.codec.encode(w));
  const text = `${JSON.stringify({ schema: WRITE_STORE_SCHEMA, gen, maxAt, writes: sorted })}\n`;
  const bytes = byteLength(text);
  const expiry = nextExpiry(ctx, { maxAt, writes: merged.writes });
  // A commit that does not grow the store is always allowed (a replacement, a remove, a prune): the store can never lock itself.
  if (keys > caps.keys && keys > held.writes.size) {
    return { kind: 'refuse', code: 'store-full', message: fullMessage(ctx, 'the number of keys', caps.keys, held.writes.size, keys, expiry) };
  }
  if (bytes > caps.bytes && bytes > currentBytes) {
    return { kind: 'refuse', code: 'store-full', message: fullMessage(ctx, 'the file size in bytes', caps.bytes, currentBytes, bytes, expiry) };
  }
  return { kind: 'write', text, outcomes: merged.outcomes, dropped: merged.dropped, keys, bytes, maxAt, warnings: usageWarnings(caps, bytes, keys, expiry) };
}

type LinkOutcome = 'linked' | 'lost' | 'temp-gone';

function linkOrClassify<W>(ctx: WriteStoreCtx<W>, temp: string, target: string): LinkOutcome {
  let delay = TRANSIENT_FIRST_MS;
  let probedAmbiguous = false;
  for (let attempt = 1; ; attempt++) {
    try {
      ctx.fs.link(temp, target);
      return 'linked';
    } catch (e) {
      const code = codeOf(e);
      if (code === '') {
        throw e;
      }
      if (code === 'EEXIST') {
        return 'lost';
      }
      if (code === 'ENOENT') {
        return 'temp-gone';
      }
      if (UNSUPPORTED_CODES.has(code)) {
        quiet(() => ctx.fs.unlink(temp));
        throw unsupportedError(ctx.dir, code, messageOf(e));
      }
      if (!TRANSIENT_CODES.has(code)) {
        quiet(() => ctx.fs.unlink(temp));
        throw ioError('linking the new generation', target, e);
      }
      if (code === 'EPERM' && !probedAmbiguous) {
        probedAmbiguous = true;
        const probe = probeHardLinks(ctx.fs, ctx.env, ctx.dir);
        if (probe.state === 'unsupported') {
          quiet(() => ctx.fs.unlink(temp));
          throw unsupportedError(ctx.dir, probe.code, probe.message);
        }
      }
      if (attempt >= TRANSIENT_ATTEMPTS) {
        quiet(() => ctx.fs.unlink(temp));
        throw transientError('linking the new generation', target, code);
      }
      ctx.env.sleep(delay);
      delay = Math.min(TRANSIENT_MAX_MS, delay * 2);
    }
  }
}

const unsupportedError = (dir: string, code: string, detail: string): StoreError =>
  new StoreError('store-unsupported', `write store: the file system of ${dir} cannot create hard links (${code}: ${detail}): this machine cannot hold the write store: move the machine configuration folder to an NTFS, ext4, APFS or similar volume (not FAT, exFAT or a network share). It is checked again at every start and every commit`);

/**
 * Admits a batch of writes in ONE generation (all or nothing). The protocol is the policy store's: read the newest and compute (pure merge, so a recompute after a
 * lost race is safe and idempotent), write a temp (fsync), exclusive hard link to the next number (EEXIST = another writer won: recompute on the new top), sync the
 * directory (POSIX), read back FROM DISK, mirror as a max, then collect old files. Refusals are values (`store-full` and the unverifiable-store codes); I/O and
 * race exhaustion throw `StoreError` (`store-busy` after five lost races: the second writer is refused cleanly, nothing is half written).
 */
export function commitWrites<W>(ctx: WriteStoreCtx<W>, incoming: readonly W[], options: MergeOptions<W> = {}): WriteCommit {
  ctx.fs.mkdirp(ctx.dir);
  let probed = false;
  let lastCause = 'another writer committed first';
  for (let attempt = 1; attempt <= COMMIT_ATTEMPTS; attempt++) {
    const current = loadNewest(ctx);
    if (current.state === 'none' && !probed) {
      const probe = probeHardLinks(ctx.fs, ctx.env, ctx.dir);
      if (probe.state === 'unsupported') {
        throw unsupportedError(ctx.dir, probe.code, probe.message);
      }
      if (probe.state === 'inconclusive') {
        throw new StoreError('store-transient', `write store: could not check hard links in ${ctx.dir} (${probe.code}: ${probe.message}): check that the folder is writable and not held by a scanner, then run the command again`);
      }
      probed = true;
    }
    const p = plan(ctx, current, incoming, options);
    if (p.kind === 'refuse') {
      return { status: 'refused', code: p.code, message: p.message };
    }
    if (p.kind === 'none') {
      return { status: 'unchanged', outcomes: p.outcomes, warnings: p.warnings };
    }

    const gen = (current.state === 'ok' ? current.gen : 0) + 1;
    const temp = ctx.fs.join(ctx.dir, `${TEMP_PREFIX}${ctx.env.unique()}`);
    const target = ctx.fs.join(ctx.dir, writeGenerationName(gen));
    try {
      retryTransient(ctx.env, 'writing a temp file', temp, () => ctx.fs.createFileSynced(temp, p.text));
    } catch (e) {
      if (e instanceof StoreError) {
        throw e;
      }
      throw ioError('writing a temp file', temp, e);
    }
    const linked = linkOrClassify(ctx, temp, target);
    if (linked !== 'linked') {
      if (linked === 'lost') {
        quiet(() => ctx.fs.unlink(temp));
      }
      lastCause = linked === 'lost' ? `generation ${gen} was published by another writer first` : `the temp file ${temp} vanished before the link (a sweep)`;
      continue;
    }
    quiet(() => ctx.fs.unlink(temp));
    const dirSync = ctx.fs.syncDir(ctx.dir);

    let onDisk: string;
    try {
      onDisk = retryTransient(ctx.env, 'reading back the new generation', target, () => ctx.fs.readFile(target));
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
    const digest = sha256(p.text);
    if (sha256(onDisk) !== digest) {
      throw new StoreError('store-io', `write store: ${target} does not hold the content that was just published (the disk or a scanner changed it): nothing was acknowledged; check the disk and any antivirus quarantine, then run the command again`);
    }
    let names: string[];
    try {
      names = ctx.fs.list(ctx.dir);
    } catch (e) {
      throw ioError('listing', ctx.dir, e);
    }
    const highest = generationsIn(names).pop() ?? 0;
    if (highest > gen) {
      lastCause = `generation ${gen} is no longer the highest (${highest} exists)`;
      continue;
    }

    let mirror: { ok: true; value: WriteMirror } | { ok: false; message: string };
    try {
      mirror = { ok: true, value: writeMirrorMax(ctx, { gen, maxAt: p.maxAt, digest }) };
    } catch (e) {
      // Same rule as ioError: an error without errno that is not a StoreError is a bug or a crash, never "the mirror failed".
      if (codeOf(e) === '' && !(e instanceof StoreError)) {
        throw e;
      }
      mirror = { ok: false, message: `${messageOf(e)} (the write store is committed; a restore of an older store is not detected until the mirror is written: run the command again or fix the file)` };
    }
    const warnings = [...p.warnings];
    if (!mirror.ok) {
      warnings.push(`[warn] ${mirror.message}`);
    }
    try {
      for (const f of collectWriteGarbage(ctx).failed) warnings.push(`[warn] ${ctx.fs.join(ctx.dir, f.name)} could not be removed (${f.code}): it is retried at the next commit`);
    } catch (e) {
      warnings.push(`[warn] cleanup of old write store files failed (${messageOf(e)}): it is retried at the next commit`);
    }
    return { status: 'committed', gen, outcomes: p.outcomes, dropped: p.dropped, bytes: p.bytes, keys: p.keys, warnings, dirSync, mirror };
  }
  throw new StoreError('store-busy', `write store: ${COMMIT_ATTEMPTS} commits in a row did not reach the disk (${lastCause}): another process keeps writing the store of ${ctx.dir}; wait a few seconds and run the command again; nothing was written and the documents stay queued`);
}

/** Forgets the expired tombstones without adding anything (a commit of nothing that still prunes). `unchanged` when nothing has expired. */
export function pruneWrites<W>(ctx: WriteStoreCtx<W>, options: MergeOptions<W> = {}): WriteCommit {
  return commitWrites(ctx, [], options);
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// Garbage collection

export interface WriteGarbage {
  deletedGenerations: string[];
  sweptTemps: string[];
  failed: { name: string; code: string }[];
}

/** Deletes generations below the 3 newest (never the highest) and temps older than 10 minutes. Only exact names are touched. */
export function collectWriteGarbage<W>(ctx: WriteStoreCtx<W>): WriteGarbage {
  const result: WriteGarbage = { deletedGenerations: [], sweptTemps: [], failed: [] };
  let names: string[];
  try {
    names = ctx.fs.list(ctx.dir);
  } catch (e) {
    if (codeOf(e) === 'ENOENT') {
      return result;
    }
    throw ioError('listing', ctx.dir, e);
  }
  const gens = generationsIn(names);
  for (const gen of gens.slice(0, Math.max(0, gens.length - KEEP_GENERATIONS))) {
    const name = writeGenerationName(gen);
    try {
      ctx.fs.unlink(ctx.fs.join(ctx.dir, name));
      result.deletedGenerations.push(name);
    } catch (e) {
      if (codeOf(e) !== 'ENOENT') {
        result.failed.push({ name, code: codeOf(e) });
      }
    }
  }
  const now = ctx.env.nowMs();
  for (const name of names) {
    if (!name.startsWith(TEMP_PREFIX)) {
      continue;
    }
    const path = ctx.fs.join(ctx.dir, name);
    try {
      if (now - ctx.fs.mtimeMs(path) <= TEMP_MAX_AGE_MS) {
        continue;
      }
      ctx.fs.unlink(path);
      result.sweptTemps.push(name);
    } catch (e) {
      if (codeOf(e) !== 'ENOENT') {
        result.failed.push({ name, code: codeOf(e) });
      }
    }
  }
  return result;
}
