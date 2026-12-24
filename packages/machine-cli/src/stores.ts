import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import {
  AUDIT_KEEP_TAIL_LINES,
  AUDIT_SEGMENT_MAX_BYTES,
  GENESIS_HASH,
  appendAudit,
  buildSealLine,
  retentionWarning,
  verifyAuditChain,
  verifyJunction,
  verifySegment,
  type Json,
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
    if (!existsSync(file)) return;
    const corrupt = (why: string) => new Error(`${file} is corrupt or invalid (${why}): the call counters cannot be trusted; restore it from a backup or delete it to restart every counter from zero`);
    let raw: { v?: unknown; counts?: unknown };
    try {
      raw = JSON.parse(readFileSync(file, 'utf8')) as typeof raw;
    } catch {
      throw corrupt('not valid JSON');
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw corrupt('unexpected shape');
    if (raw.v !== 1 || typeof raw.counts !== 'object' || raw.counts === null || Array.isArray(raw.counts)) throw corrupt('unexpected shape');
    for (const [key, value] of Object.entries(raw.counts)) {
      if (!Number.isSafeInteger(value) || (value as number) < 0) throw corrupt(`counter ${JSON.stringify(key)} is not a count`);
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

  constructor(private readonly file: string, options: AuditLogOptions = {}) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    this.layout = auditLayout(file);
    this.segmentMaxBytes = options.segmentMaxBytes ?? AUDIT_SEGMENT_MAX_BYTES;
    this.keepTailLines = options.keepTailLines ?? AUDIT_KEEP_TAIL_LINES;
    this.notice = options.onNotice ?? ((text) => process.stderr.write(`[machine] ${text}\n`));
    this.rotationHook = options.rotationStepHook ?? (() => undefined);
    const now = options.now ?? (() => new Date());
    cleanLeftovers(this.layout);
    this.migrateIfNeeded(options, now);
    this.openChain();
    this.finishMigration(now);
  }

  // ---------------------------------------------------------------- open

  /** ROT-13: a single log above the segment limit and no archive yet is cut into segments, byte for byte, before anything else reads it. */
  private migrateIfNeeded(options: AuditLogOptions, now: () => Date): void {
    const layout = this.layout;
    if (!existsSync(this.file)) return;
    if (listArchives(layout).archives.length > 0) return;
    // A record without an archive is a migration that stopped before it renamed anything: the original is whole, the plan is redone.
    const stale = readMigrationRecord(layout);
    if (stale !== undefined && !stale.completed) rmSync(migrationFile(layout), { force: true });
    if (statSync(this.file).size <= this.segmentMaxBytes) return;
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

  private openChain(): void {
    const layout = this.layout;
    const file = this.file;
    const { archives } = listArchives(layout);
    const newest = archives[archives.length - 1];
    let lines = existsSync(file) ? readLines(file) : [];

    const headFromNewest = (): void => {
      const n = newest as ArchiveInfo;
      const last = parseEdge(readLastLine(n.path));
      if (last === null || last.seq !== n.lastSeq) {
        throw new Error(`${n.path} is broken: its last entry is not entry #${n.lastSeq + 1} as its name says, or does not match its hash. The archive was edited or replaced; keep a copy for the investigation, then restore it from a backup`);
      }
      this.prev = last.hash;
      this.seq = last.seq + 1;
    };
    const broken = (message: string): Error => new Error(`${file} is broken: ${message}. The log was edited or damaged; keep a copy for the investigation, then move it away to start a new log`);

    if (lines.length === 0) {
      if (newest !== undefined) headFromNewest();
      return;
    }
    let first: { seq: number; prev: string } | undefined;
    try {
      const p = JSON.parse(lines[0] as string) as unknown;
      if (isRecord(p) && typeof p.seq === 'number' && Number.isInteger(p.seq) && p.seq >= 0 && typeof p.prev === 'string') first = { seq: p.seq, prev: p.prev };
    } catch {
      first = undefined;
    }

    if (newest === undefined) {
      if (first !== undefined && first.seq > 0) {
        throw new Error(`${file} starts at entry #${first.seq + 1} but ${layout.archiveDir} holds no archive: the segments before it were deleted or moved away. Restore the archive folder from a backup; to accept the loss, keep a copy for the investigation and move ${file} away to start a new log`);
      }
      // A log that never rotated: the whole-chain check of before, with its messages.
      const result = verifyAuditChain(lines);
      if (!result.ok) throw broken(result.message);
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
    if (junction !== null) throw broken(junction.message);
    const result = verifySegment(lines, { startSeq: first.seq, startPrev: first.prev });
    if (!result.ok) throw broken(result.message);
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
      if (problem !== null) this.warnings.push(`audit: ${problem.message}`);
    }
    const warning = retentionWarning(archives.length, archives.reduce((s, a) => s + a.bytes, 0));
    if (warning !== null) this.warnings.push(warning);
  }

  /** Step 6 of a migration and its record: the `audit-migrated` entry is written once, whatever step a crash stopped at. */
  private finishMigration(now: () => Date): void {
    const record = readMigrationRecord(this.layout);
    if (record === undefined || record.completed) return;
    if (listArchives(this.layout).archives.length === 0) return;
    const present = existsSync(this.file) && readLines(this.file).some((l) => {
      try {
        const e = (JSON.parse(l) as { entry?: { event?: unknown; originalSha256?: unknown } }).entry;
        return e?.event === 'audit-migrated' && e.originalSha256 === record.originalSha256;
      } catch {
        return false;
      }
    });
    if (!present) this.writeSeal({ event: 'audit-migrated', segments: record.pieces.length, entries: record.originalEntries, originalSha256: record.originalSha256 });
    writeMigrationRecord(this.layout, { ...record, completed: true, at: record.at || now().toISOString() });
  }

  // ---------------------------------------------------------------- write

  write(entry: Record<string, Json>): void {
    const incoming = Buffer.byteLength(appendAudit({ prevHash: this.prev, seq: this.seq, entry }).line) + 1;
    this.rotateIfNeeded(incoming);
    // The rotation appends its own entry: the line is chained after it, so it is built after.
    const { line, hash } = appendAudit({ prevHash: this.prev, seq: this.seq, entry });
    appendFileSync(this.file, `${line}\n`, { mode: 0o600 });
    this.prev = hash;
    this.seq += 1;
  }

  /** ROT-1: cut the active segment before the line that would take it above the limit. Under its own lock (the writers outside the daemon already hold `<file>.lock`). */
  private rotateIfNeeded(incomingBytes: number): void {
    const size = existsSync(this.file) ? statSync(this.file).size : 0;
    if (size + incomingBytes <= this.segmentMaxBytes) return;
    withFileLock(`${this.file}.rotate`, () => {
      const result = rotateFiles(this.layout, readLines(this.file), { keepTailLines: this.keepTailLines, hook: this.rotationHook });
      this.rotationHook(6);
      this.writeSeal({ event: 'audit-rotated', archive: result.archiveName, firstSeq: result.firstSeq, lastSeq: result.lastSeq, lastHash: result.lastHash, entries: result.entries, bytes: result.bytes });
      this.notice(`audit: rotated ${basename(this.file)}: ${result.entries} entries (#${result.firstSeq + 1}..#${result.lastSeq + 1}) archived in ${result.archiveName}; the newest ${this.keepTailLines} stay in the active file (nothing is deleted)`);
    });
  }

  /** A chained seal entry (`audit-rotated`, `audit-pruned`, `audit-migrated`) after the last line written. */
  writeSeal(fields: SealFields): void {
    if (this.seq === 0) throw new Error(`${this.file} is empty: a seal entry continues a last written line, there is none`);
    const { line, hash } = buildSealLine(fields, { seq: this.seq - 1, hash: this.prev });
    appendFileSync(this.file, `${line}\n`, { mode: 0o600 });
    this.prev = hash;
    this.seq += 1;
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
