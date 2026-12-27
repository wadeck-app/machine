import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import {
  AUDIT_KEEP_TAIL_LINES,
  AUDIT_RETENTION_DAYS,
  AUDIT_SEGMENT_MAX_BYTES,
  AUDIT_USUAL_SWEEP_ARCHIVES,
  AUDIT_USUAL_SWEEP_SPAN_DAYS,
  GENESIS_HASH,
  appendAudit,
  buildSealLine,
  parseArchiveName,
  planAgePrune,
  retentionWarning,
  verifyAuditChain,
  verifyJunction,
  verifySegment,
  type Json,
  type PruneCandidate,
  type SealFields,
} from '@wadeck-app/machine-core';
import {
  auditLayout,
  cleanLeftovers,
  completeOverlap,
  listArchives,
  migrateFiles,
  migrationFile,
  parseEdge,
  pruneCandidates,
  planMigrationOfFile,
  readFirstLine,
  readLastLine,
  readLines,
  readMigrationRecord,
  rotateFiles,
  writeMigrationRecord,
  type ArchiveInfo,
  type AuditLayout,
  type EdgeLine,
  type MigrationStepHook,
  type RotationStepHook,
} from './auditStore.js';
import { withFileLock, writeFileAtomic } from './fsutil.js';

/** Call counters of policy entries (decision 44), kept across restarts: a restart must never reset a limit. */
export class FileUsageStore {
  // A Map: the correctness of a counter must not depend on what its key looks like (no prototype keys).
  private readonly counts = new Map<string, number>();

  constructor(private readonly file: string) {
    if (!existsSync(file)) {
      return;
    }
    const corrupt = (why: string) => new Error(`${file} is corrupt or invalid (${why}): the call counters cannot be trusted; restore it from a backup or delete it to restart every counter from zero`);
    let raw: { v?: unknown; counts?: unknown };
    try {
      raw = JSON.parse(readFileSync(file, 'utf8')) as typeof raw;
    } catch {
      throw corrupt('not valid JSON');
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw corrupt('unexpected shape');
    }
    if (raw.v !== 1 || typeof raw.counts !== 'object' || raw.counts === null || Array.isArray(raw.counts)) {
      throw corrupt('unexpected shape');
    }
    for (const [key, value] of Object.entries(raw.counts)) {
      if (!Number.isSafeInteger(value) || (value as number) < 0) {
        throw corrupt(`counter ${JSON.stringify(key)} is not a count`);
      }
      this.counts.set(key, value as number);
    }
  }

  count(key: string): number {
    return this.counts.get(key) ?? 0;
  }

  record(key: string): void {
    this.counts.set(key, this.count(key) + 1);
    // JSON.stringify of an object literal with a "__proto__" key would drop it: write the entries as pairs of an array.
    const counts: Record<string, number> = Object.create(null) as Record<string, number>;
    for (const [k, v] of this.counts) Object.defineProperty(counts, k, { value: v, enumerable: true, writable: true, configurable: true });
    writeFileAtomic(this.file, `${JSON.stringify({ v: 1, counts }, null, 2)}\n`, 0o600);
  }
}

export interface AuditLogOptions {
  /** ROT-1: the active segment is cut when it would grow above this (default 4 MiB). Tests lower it. */
  segmentMaxBytes?: number;
  /** ROT-2: the newest lines that stay in the active segment (default 2000, the idle-suspend script reads them). Tests lower it. */
  keepTailLines?: number;
  /** Said when the log rotates or migrates (default: one `[machine]` line on stderr). Never silent. */
  onNotice?: (text: string) => void;
  /** Tests only: called before step n (1..6) of a rotation; throwing simulates a crash there. */
  rotationStepHook?: RotationStepHook;
  /** Tests only: called before step n (1..5) of a migration; throwing simulates a crash there. */
  migrationStepHook?: MigrationStepHook;
  now?: () => Date;
  /**
   * Retention of the archives (D-7-2, D-7-6): when set, the log sweeps the archives older than 90 days after a rotation and at most once per 24 h from
   * `write` (no timer), and `sweepAtStart()` does it at once. Unset (the CLI, the wake log writers, tests): nothing is ever deleted by this log.
   */
  retention?: RetentionOptions;
  /**
   * MACH-307: take `<file>.lock` (the lock every other writer holds around `new FileAuditLog(file).write(...)`) for each write, so that the head read
   * from the file and the line appended after it are one step. Set by the long-lived writer (the daemon). Do NOT set it when the caller already holds
   * the lock (the lock is not re-entrant): the short-lived writers of the CLI do.
   */
  lockWrites?: boolean;
}

export interface RetentionOptions {
  /** Default 90 (`AUDIT_RETENTION_DAYS`). */
  days?: number;
  /** A `[warn]` of the daemon log (the text has no `[warn]` prefix). Told at most once per text and per day. Never silent. */
  warn: (text: string) => void;
  /**
   * Called before each sweep with the seq of the last entry. Returns the seq up to which the usage stats are durable (an archive above it is kept), or
   * undefined when there are no usage stats. Throwing skips the sweep and is a `[warn]`.
   */
  beforeSweep?: (headSeq: number) => number | undefined;
  /** Called after each sweep that ran (a failure of it is a `[warn]` and never reaches `write`): the daemon sweeps `wake-audit.log` here. */
  afterSweep?: (nowMs: number, atStart: boolean) => void;
  /** Default 24 h. Tests only. */
  intervalMs?: number;
  /** Tests only: the delete of a file. */
  unlink?: (path: string) => void;
}

export interface AgeSweepOptions {
  /** The clock (epoch ms). Never read from the system here. */
  nowMs: number;
  /** Default `AUDIT_RETENTION_DAYS`. */
  days?: number;
  /** Written in the seal. Default `daemon`. */
  via?: string;
  /** Apply a plan that removes more than usual (D-7-16). Default false: the plan is refused and told. The daemon start sets it (Q-S2). */
  allowUnusual?: boolean;
  /** An archive whose last entry is above this seq is not deleted (the usage stats are not durable up to it, spec 3.3). */
  statsThroughSeq?: number;
  /** Tests only: called after the seal is written and before the first file is deleted; throwing simulates a crash there. */
  afterSeal?: () => void;
  /** Tests only: the delete of a file (a failure is an injected EBUSY). */
  unlink?: (path: string) => void;
}

export interface AgeSweepResult {
  /** Archives deleted (their sidecars are not counted). */
  deleted: number;
  sealWritten: boolean;
  /** Every reason something that could be deleted was not, with the path and the next step. */
  warnings: string[];
  /** The alarm text of a sweep that removed (or would remove, once confirmed) more than usual. */
  unusual: string | null;
  /** Set when an unusual plan was NOT applied: nothing was sealed or deleted. */
  refused?: string;
  /** Files that could not be deleted (path, cause, next step); the seal is already written, the next sweep retries. */
  failed: string[];
}

const SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** The ranges of the `audit-pruned` entries in these lines (the active file): what a previous sweep already decided to delete. A line that is not an entry with that event is ignored. */
function sealedRanges(lines: readonly string[]): { firstSeq: number; lastSeq: number }[] {
  const out: { firstSeq: number; lastSeq: number }[] = [];
  for (const line of lines) {
    if (!line.includes('"audit-pruned"')) {
      continue;
    }
    try {
      const e = (JSON.parse(line) as { entry?: { event?: unknown; firstSeq?: unknown; lastSeq?: unknown } }).entry;
      if (e?.event === 'audit-pruned' && typeof e.firstSeq === 'number' && typeof e.lastSeq === 'number') {
        out.push({ firstSeq: e.firstSeq, lastSeq: e.lastSeq });
      }
    } catch {
      // A damaged line is the business of the verification, not of the sweep.
    }
  }
  return out;
}

/** The time (epoch ms) of the newest entry that has one (a seal has none); 0 when no line has a readable time. */
function newestEntryMsOf(lines: readonly string[]): number {
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const ts = (JSON.parse(lines[i] as string) as { entry?: { ts?: unknown } }).entry?.ts;
      const ms = typeof ts === 'string' ? Date.parse(ts) : Number.NaN;
      if (Number.isFinite(ms)) {
        return ms;
      }
    } catch {
      // keep looking further back
    }
  }
  return 0;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Append-only, hash-chained audit log (T-07). Refuses to open a log that does not verify.
 *
 * Rotation (audit-rotation.md): when the active file would grow above `segmentMaxBytes` it is cut at a line boundary into an archive in
 * `<prefix>-archive/` (no line is re-hashed: `seq` and `prev` continue), the newest lines stay, and a chained `audit-rotated` entry seals the cut. Opening
 * verifies the active segment in full and its junction with the newest archive; the older archives are verified by `machine audit verify`.
 */
export class FileAuditLog {
  private prev = GENESIS_HASH;
  private seq = 0;
  private readonly layout: AuditLayout;
  private readonly segmentMaxBytes: number;
  private readonly keepTailLines: number;
  private readonly notice: (text: string) => void;
  private readonly rotationHook: RotationStepHook;
  /** Problems found at open that do not stop the log (a broken junction between OLD archives, too many archives): the daemon prints them. */
  readonly warnings: string[] = [];
  private readonly clock: () => Date;
  private readonly retention: RetentionOptions | undefined;
  private lastSweepAt: number | undefined;
  private readonly lockWrites: boolean;
  /** True while this instance holds `<file>.lock` (the lock is not re-entrant). */
  private holdingLock = false;
  /** Size of the file right after this instance read it (open) or appended to it: a different size means someone else wrote or rotated since. */
  private knownSize = 0;
  /** Warning text to the day it was last told: once per cause per day. */
  private readonly warnedOn = new Map<string, string>();

  constructor(private readonly file: string, options: AuditLogOptions = {}) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    this.layout = auditLayout(file);
    this.segmentMaxBytes = options.segmentMaxBytes ?? AUDIT_SEGMENT_MAX_BYTES;
    this.keepTailLines = options.keepTailLines ?? AUDIT_KEEP_TAIL_LINES;
    this.notice = options.onNotice ?? ((text) => process.stderr.write(`[machine] ${text}\n`));
    this.rotationHook = options.rotationStepHook ?? (() => undefined);
    const now = options.now ?? (() => new Date());
    this.clock = now;
    this.lockWrites = options.lockWrites === true;
    if (options.retention !== undefined) {
      this.retention = options.retention;
    }
    cleanLeftovers(this.layout);
    this.migrateIfNeeded(options, now);
    this.openChain();
    this.knownSize = this.sizeOnDisk();
    this.finishMigration(now);
  }

  // ---------------------------------------------------------------- open

  /** ROT-13: a single log above the segment limit and no archive yet is cut into segments, byte for byte, before anything else reads it. */
  private migrateIfNeeded(options: AuditLogOptions, now: () => Date): void {
    const layout = this.layout;
    if (!existsSync(this.file)) {
      return;
    }
    if (listArchives(layout).archives.length > 0) {
      return;
    }
    // A record without an archive is a migration that stopped before it renamed anything: the original is whole, the plan is redone.
    const stale = readMigrationRecord(layout);
    if (stale !== undefined && !stale.completed) {
      rmSync(migrationFile(layout), { force: true });
    }
    if (statSync(this.file).size <= this.segmentMaxBytes) {
      return;
    }
    const planned = planMigrationOfFile(layout, { segmentMaxBytes: this.segmentMaxBytes, keepTailLines: this.keepTailLines });
    if (!planned.ok) {
      // Fewer lines than the tail kept in the active file: nothing to cut, the log is opened (and verified) as it is.
      if (/nothing to migrate/.test(planned.message)) {
        this.notice(`audit: ${this.file} is above ${this.segmentMaxBytes} bytes but holds too few lines to cut: ${planned.message}`);
        return;
      }
      throw new Error(`${this.file} cannot be migrated: ${planned.message}`);
    }
    migrateFiles(layout, planned.plan, now(), options.migrationStepHook);
    this.notice(`audit: migrated ${basename(this.file)} (${planned.plan.entries} entries, ${(planned.plan.originalBytes / (1024 * 1024)).toFixed(1)} MiB) into ${planned.plan.segments} segments of at most ${this.segmentMaxBytes} bytes; the chain is unchanged and no line was rewritten (original sha256 ${planned.plan.originalSha256}, recorded in ${migrationFile(layout)})`);
  }

  private headFromArchive(n: ArchiveInfo): void {
    const last = parseEdge(readLastLine(n.path));
    if (last === null || last.seq !== n.lastSeq) {
      throw new Error(`${n.path} is broken: its last entry is not entry #${n.lastSeq + 1} as its name says, or does not match its hash. The archive was edited or replaced; keep a copy for the investigation, then restore it from a backup`);
    }
    this.prev = last.hash;
    this.seq = last.seq + 1;
  }

  private sizeOnDisk(): number {
    return existsSync(this.file) ? statSync(this.file).size : 0;
  }

  /**
   * MACH-307: another writer (a `machine send` run by the daemon, a CLI command) appended or rotated since this instance last touched the file: the head
   * is read again from the newest line. One stat per write; the tail is read only when the size differs. Throws when the new head cannot be trusted
   * (never a guess: a line chained after a wrong head forks the chain).
   */
  private resyncHead(): number {
    const size = this.sizeOnDisk();
    if (size === this.knownSize) {
      return size;
    }
    if (size === 0) {
      const newest = listArchives(this.layout).archives.at(-1);
      if (newest === undefined) {
        throw new Error(`${this.file} was emptied or deleted while it was open (this process had written up to entry #${this.seq}): nothing is appended to it. Keep a copy of what is left for the investigation, restore the log from a backup, then restart the daemon`);
      }
      this.headFromArchive(newest);
    } else {
      const last = parseEdge(readLastLine(this.file));
      if (last === null) {
        throw new Error(`${this.file} changed since this process wrote to it and its last line is not a valid audit entry: it is not appended to. Run machine audit verify, keep a copy for the investigation, then restore the log from a backup or move it away to start a new one`);
      }
      this.prev = last.hash;
      this.seq = last.seq + 1;
    }
    this.knownSize = size;
    return size;
  }

  /** The head is resynced and the line appended while `<file>.lock` is held when `lockWrites` is set (and it is not already held by this instance). */
  private underLock<T>(fn: () => T): T {
    if (!this.lockWrites || this.holdingLock) {
      return fn();
    }
    return withFileLock(this.file, () => {
      this.holdingLock = true;
      try {
        return fn();
      } finally {
        this.holdingLock = false;
      }
    });
  }

  private openChain(): void {
    const layout = this.layout;
    const file = this.file;
    const { archives } = listArchives(layout);
    const newest = archives[archives.length - 1];
    let lines = existsSync(file) ? readLines(file) : [];

    const headFromNewest = (): void => this.headFromArchive(newest as ArchiveInfo);
    const broken = (message: string): Error => new Error(`${file} is broken: ${message}. The log was edited or damaged; keep a copy for the investigation, then move it away to start a new log`);

    if (lines.length === 0) {
      if (newest !== undefined) {
        headFromNewest();
      }
      return;
    }
    let first: { seq: number; prev: string } | undefined;
    try {
      const p = JSON.parse(lines[0] as string) as unknown;
      if (isRecord(p) && typeof p.seq === 'number' && Number.isInteger(p.seq) && p.seq >= 0 && typeof p.prev === 'string') {
        first = { seq: p.seq, prev: p.prev };
      }
    } catch {
      first = undefined;
    }

    if (newest === undefined) {
      if (first !== undefined && first.seq > 0) {
        throw new Error(`${file} starts at entry #${first.seq + 1} but ${layout.archiveDir} holds no archive: the segments before it were deleted or moved away. Restore the archive folder from a backup; to accept the loss, keep a copy for the investigation and move ${file} away to start a new log`);
      }
      // A log that never rotated: the whole-chain check of before, with its messages.
      const result = verifyAuditChain(lines);
      if (!result.ok) {
        throw broken(result.message);
      }
      this.prev = result.lastHash;
      this.seq = result.entries;
      return;
    }

    if (first === undefined) {
      const result = verifyAuditChain(lines);
      throw broken(result.ok ? 'its first line is not an audit entry' : result.message);
    }
    const last: EdgeLine | null = parseEdge(readLastLine(newest.path));
    if (last === null || last.seq !== newest.lastSeq) {
      headFromNewest();
      return;
    }
    if (first.seq <= newest.lastSeq) {
      // Crash between steps 4 and 5 of a rotation (or of a migration): the active file still holds what the archive holds.
      lines = completeOverlap(layout, lines, { name: newest.name, lastSeq: newest.lastSeq, lastHash: last.hash }, first.seq);
      this.notice(`audit: finished an interrupted rotation of ${basename(file)}: the entries up to #${newest.lastSeq + 1} are in ${newest.name}, the active file keeps the ${lines.length} newer ones`);
      if (lines.length === 0) {
        headFromNewest();
        this.checkArchives(archives);
        return;
      }
      first = { seq: newest.lastSeq + 1, prev: last.hash };
    }
    const junction = verifyJunction({ name: newest.name, lastSeq: newest.lastSeq, lastHash: last.hash }, { name: basename(file), firstSeq: first.seq, firstPrev: first.prev });
    if (junction !== null) {
      throw broken(junction.message);
    }
    const result = verifySegment(lines, { startSeq: first.seq, startPrev: first.prev });
    if (!result.ok) {
      throw broken(result.message);
    }
    this.prev = result.lastHash;
    this.seq = result.lastSeq + 1;
    this.checkArchives(archives);
  }

  /** ROT-8: a break between OLD archives cannot affect the head this log appends to: it is a warning, never silent (`machine audit verify` names the fix). */
  private checkArchives(archives: ArchiveInfo[]): void {
    for (let i = 1; i < archives.length; i++) {
      const a = archives[i - 1] as ArchiveInfo;
      const b = archives[i] as ArchiveInfo;
      const end = parseEdge(readLastLine(a.path));
      const start = parseEdge(readFirstLine(b.path));
      if (end === null || start === null) {
        this.warnings.push(`audit: the ends of ${end === null ? a.name : b.name} cannot be read as audit entries: run machine audit verify`);
        continue;
      }
      const problem = verifyJunction({ name: a.name, lastSeq: end.seq, lastHash: end.hash, firstSeq: a.firstSeq }, { name: b.name, firstSeq: start.seq, firstPrev: start.prev });
      if (problem !== null) {
        this.warnings.push(`audit: ${problem.message}`);
      }
    }
    const warning = retentionWarning(archives.length, archives.reduce((s, a) => s + a.bytes, 0));
    if (warning !== null) {
      this.warnings.push(warning);
    }
  }

  /** Step 6 of a migration and its record: the `audit-migrated` entry is written once, whatever step a crash stopped at. */
  private finishMigration(now: () => Date): void {
    const record = readMigrationRecord(this.layout);
    if (record === undefined || record.completed) {
      return;
    }
    if (listArchives(this.layout).archives.length === 0) {
      return;
    }
    const present = existsSync(this.file) && readLines(this.file).some((l) => {
      try {
        const e = (JSON.parse(l) as { entry?: { event?: unknown; originalSha256?: unknown } }).entry;
        return e?.event === 'audit-migrated' && e.originalSha256 === record.originalSha256;
      } catch {
        return false;
      }
    });
    if (!present) {
      this.writeSeal({ event: 'audit-migrated', segments: record.pieces.length, entries: record.originalEntries, originalSha256: record.originalSha256 });
    }
    writeMigrationRecord(this.layout, { ...record, completed: true, at: record.at || now().toISOString() });
  }

  // ---------------------------------------------------------------- write

  write(entry: Record<string, Json>): void {
    const rotated = this.underLock(() => {
      const sizeBefore = this.resyncHead();
      const incoming = Buffer.byteLength(appendAudit({ prevHash: this.prev, seq: this.seq, entry }).line) + 1;
      const didRotate = this.rotateIfNeeded(incoming, sizeBefore);
      // The rotation appends its own entry: the line is chained after it, so it is built after.
      const { line, hash } = appendAudit({ prevHash: this.prev, seq: this.seq, entry });
      appendFileSync(this.file, `${line}\n`, { mode: 0o600 });
      this.prev = hash;
      this.seq += 1;
      // The size this instance left (what it saw plus its line, no second stat): a line another writer slips in unlocked shows as a difference at the next write.
      this.knownSize = didRotate ? this.sizeOnDisk() : sizeBefore + Buffer.byteLength(line) + 1;
      return didRotate;
    });
    // D-7-6: after the line is durable. A failure of the sweep never reaches the caller: "no audit, no execution" is about the line, not the cleanup.
    if (this.retention !== undefined) {
      const due = rotated || this.lastSweepAt === undefined || this.clock().getTime() - this.lastSweepAt >= (this.retention.intervalMs ?? SWEEP_INTERVAL_MS);
      if (due) {
        this.sweepFromTrigger(false);
      }
    }
  }

  /** ROT-1: cut the active segment before the line that would take it above the limit. Under its own lock (the writers outside the daemon already hold `<file>.lock`). Returns whether it rotated. */
  private rotateIfNeeded(incomingBytes: number, size: number): boolean {
    if (size + incomingBytes <= this.segmentMaxBytes) {
      return false;
    }
    withFileLock(`${this.file}.rotate`, () => {
      const result = rotateFiles(this.layout, readLines(this.file), { keepTailLines: this.keepTailLines, hook: this.rotationHook });
      this.rotationHook(6);
      this.writeSeal({ event: 'audit-rotated', archive: result.archiveName, firstSeq: result.firstSeq, lastSeq: result.lastSeq, lastHash: result.lastHash, entries: result.entries, bytes: result.bytes });
      this.notice(`audit: rotated ${basename(this.file)}: ${result.entries} entries (#${result.firstSeq + 1}..#${result.lastSeq + 1}) archived in ${result.archiveName}; the newest ${this.keepTailLines} stay in the active file (archives older than ${AUDIT_RETENTION_DAYS} days are deleted by the daemon)`);
    });
    return true;
  }

  /** A chained seal entry (`audit-rotated`, `audit-pruned`, `audit-migrated`) after the last line written. */
  writeSeal(fields: SealFields): void {
    this.underLock(() => {
      const sizeBefore = this.resyncHead();
      if (this.seq === 0) {
        throw new Error(`${this.file} is empty: a seal entry continues a last written line, there is none`);
      }
      const { line, hash } = buildSealLine(fields, { seq: this.seq - 1, hash: this.prev });
      appendFileSync(this.file, `${line}\n`, { mode: 0o600 });
      this.prev = hash;
      this.seq += 1;
      this.knownSize = sizeBefore + Buffer.byteLength(line) + 1;
    });
  }

  // ---------------------------------------------------------------- retention (D-7-2 .. D-7-14)

  /** Daemon start (Q-S2: the sweep runs whatever the stop duration, so an unusual plan is applied and told). Call after the usage stats caught up. Never throws. */
  sweepAtStart(): AgeSweepResult | undefined {
    if (this.retention === undefined) {
      throw new Error(`${this.file} was opened without the \`retention\` option: it deletes nothing. Pass \`retention\` when opening the log of the daemon`);
    }
    return this.sweepFromTrigger(true);
  }

  private warnOnce(text: string): void {
    const day = this.clock().toISOString().slice(0, 10);
    if (this.warnedOn.get(text) === day) {
      return;
    }
    this.warnedOn.set(text, day);
    this.retention?.warn(text);
  }

  private sweepFromTrigger(atStart: boolean): AgeSweepResult | undefined {
    const retention = this.retention as RetentionOptions;
    const days = retention.days ?? AUDIT_RETENTION_DAYS;
    const nowMs = this.clock().getTime();
    // Set first: a sweep that fails is retried at the next trigger (a rotation, 24 h, a start), not by every write.
    this.lastSweepAt = nowMs;
    let result: AgeSweepResult | undefined;
    try {
      const statsThroughSeq = retention.beforeSweep?.(this.lastSeq());
      result = this.pruneOlderThan({
        nowMs,
        days,
        allowUnusual: atStart,
        ...(statsThroughSeq === undefined ? {} : { statsThroughSeq }),
        ...(retention.unlink === undefined ? {} : { unlink: retention.unlink }),
      });
      for (const w of result.warnings) this.warnOnce(w);
      if (result.refused !== undefined) {
        this.warnOnce(result.refused);
      } else if (result.unusual !== null) {
        this.warnOnce(result.unusual);
      }
    } catch (e) {
      this.warnOnce(`audit: the sweep of the archives older than ${days} days failed (${(e as Error).message}): nothing is deleted until it succeeds and the log itself is not affected. It is retried at the next rotation, the next start and every 24 h; \`machine audit verify\` checks ${this.layout.archiveDir}`);
    }
    try {
      retention.afterSweep?.(nowMs, atStart);
    } catch (e) {
      this.warnOnce(`audit: the sweep that follows the audit sweep failed (${(e as Error).message}): it is retried at the next trigger and no command is affected`);
    }
    return result;
  }

  /**
   * The age based prune of the daemon (D-7-3): the `audit-pruned` seal is chained from THIS log's head FIRST, then the archives are deleted, oldest first
   * (one failure stops the run: what stays is always a suffix, never a hole). A crash or a failed delete leaves a seal and files: the next call finishes
   * the deletion of every archive inside a sealed range without a second seal (D-7-7). Never the newest archive nor the active file; nothing at all when
   * the clock is earlier than the newest entry. Never throws for a delete that fails; the result says what was kept and why.
   */
  pruneOlderThan(options: AgeSweepOptions): AgeSweepResult {
    const layout = this.layout;
    const days = options.days ?? AUDIT_RETENTION_DAYS;
    const unlink = options.unlink ?? unlinkSync;
    const result: AgeSweepResult = { deleted: 0, sealWritten: false, warnings: [], unusual: null, failed: [] };
    const active = existsSync(this.file) ? readLines(this.file) : [];

    // 1. Finish what a seal of the active file already decided (crash, failed delete), then the sidecars whose archive is gone.
    const sealed = sealedRanges(active);
    const listed = listArchives(layout).archives;
    const newest = listed[listed.length - 1];
    const covered = listed.filter((a) => a !== newest && sealed.some((s) => a.firstSeq >= s.firstSeq && a.lastSeq <= s.lastSeq));
    this.deleteArchives(covered, unlink, result, (n) => `finished deleting ${n} archive${n === 1 ? '' : 's'} that an audit-pruned entry already records`);
    this.removeOrphanSidecars(unlink, result);
    if (result.failed.length > 0) {
      return result;
    }

    // 2. The plan by age.
    const plan = planAgePrune(pruneCandidates(layout), { nowMs: options.nowMs, newestEntryMs: newestEntryMsOf(active), days, archiveDir: layout.archiveDir, via: options.via ?? 'daemon' });
    if (!plan.ok) {
      result.refused = plan.message;
      return result;
    }
    result.warnings.push(...plan.warnings);
    if (plan.seal === null) {
      return result;
    }
    const first = plan.delete[0] as PruneCandidate;
    const last = plan.delete[plan.delete.length - 1] as PruneCandidate;
    const range = `${plan.delete.length} archive${plan.delete.length === 1 ? '' : 's'} (#${first.firstSeq + 1}..#${last.lastSeq + 1}, ${first.oldestTs} .. ${last.newestTs}) in ${layout.archiveDir}`;
    const above = options.statsThroughSeq;
    if (above !== undefined && plan.delete.some((a) => a.lastSeq > above)) {
      result.warnings.push(`${range} are past ${days} days but were kept: the usage stats (last-use.json) are durable only up to entry #${above + 1}, so deleting them could lose a last use. Nothing was sealed or deleted; the sweep runs again at the next rotation, start or 24 h, once last-use.json is written (see the earlier warning about it)`);
      return result;
    }
    result.unusual = plan.unusual;
    if (plan.unusual !== null && options.allowUnusual !== true) {
      result.refused = `the sweep would remove ${range}, more than usual (at most ${AUDIT_USUAL_SWEEP_ARCHIVES} archives and ${AUDIT_USUAL_SWEEP_SPAN_DAYS} days of history): nothing was sealed or deleted, all ${plan.keep.length + plan.delete.length} archives are kept. It is normal after the daemon was stopped for a long time; otherwise the system clock may be set too far ahead (check the date). To apply it: \`machine stop\` then \`machine daemon\` (a start deletes whatever is past ${days} days and records it as an audit-pruned entry), or with the daemon stopped \`machine audit prune --keep ${plan.keep.length}\``;
      return result;
    }

    // 3. The seal first (chained from the live head), then the files.
    this.writeSeal(plan.seal);
    result.sealWritten = true;
    options.afterSeal?.();
    const sealSeq = this.seq;
    this.deleteArchives(plan.delete.map((c) => ({ name: c.name, path: join(layout.archiveDir, c.name) })), unlink, result, (n) => `pruned ${n} archive${n === 1 ? '' : 's'} (#${first.firstSeq + 1}..#${last.lastSeq + 1}, ${first.oldestTs} .. ${last.newestTs}), recorded in entry #${sealSeq}`);
    return result;
  }

  /** Deletes the archives oldest first with their sidecars. The first archive that cannot be deleted stops the run (the rest stays a suffix); a sidecar that cannot be deleted does not. */
  private deleteArchives(list: readonly { name: string; path: string }[], unlink: (path: string) => void, result: AgeSweepResult, what: (deleted: number) => string): void {
    if (list.length === 0) {
      return;
    }
    let deleted = 0;
    const fail = (path: string, e: unknown, note: string): void => {
      const text = `could not delete ${path} (${(e as Error).message}): the audit-pruned entry is already recorded, so nothing is lost and ${note}. If it persists, close what holds the file open (antivirus, backup, indexer, an editor) or delete it by hand, then run \`machine audit verify\``;
      result.failed.push(text);
      result.warnings.push(text);
    };
    for (const a of list) {
      try {
        unlink(a.path);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
          fail(a.path, e, `this archive and the newer ones past the retention stay (so the log keeps no hole); the next sweep (next rotation, start or 24 h) retries`);
          break;
        }
      }
      deleted += 1;
      result.deleted += 1;
      const side = `${a.path}.meta.json`;
      try {
        unlink(side);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
          fail(side, e, 'only its counts are left; the next sweep removes it');
        }
      }
    }
    this.notice(`audit: ${what(deleted)}${result.failed.length > 0 ? `; ${result.failed.length} file(s) could not be deleted (see the warning)` : ''}`);
  }

  /** A sidecar whose archive is gone (a delete that stopped between the two files) is removed. */
  private removeOrphanSidecars(unlink: (path: string) => void, result: AgeSweepResult): void {
    const dir = this.layout.archiveDir;
    if (!existsSync(dir)) {
      return;
    }
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.meta.json')) {
        continue;
      }
      const base = name.slice(0, -'.meta.json'.length);
      if (!parseArchiveName(base, this.layout.prefix).ok || existsSync(join(dir, base))) {
        continue;
      }
      const path = join(dir, name);
      try {
        unlink(path);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
          continue;
        }
        const text = `could not delete ${path} (${(e as Error).message}): its archive is already gone, only its counts are left; the next sweep retries`;
        result.failed.push(text);
        result.warnings.push(text);
      }
    }
  }

  /** Seq of the last line written (-1 when the log is empty). */
  lastSeq(): number {
    return this.seq - 1;
  }

  /** Hash of the last line: store it elsewhere to detect a log cut off at its end. */
  lastHash(): string {
    return this.prev;
  }
}
