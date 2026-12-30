import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import {
  AUDIT_RETENTION_DAYS,
  AUDIT_SEGMENT_MAX_BYTES,
  retentionWarning,
  archiveSidecarName,
  auditLineHashOk,
  classifyAuditLine,
  parseArchiveName,
  planMigration,
  planRotation,
  verifyAuditSegments,
  type AuditSegmentProblem,
  type MigrationPiece,
  type PruneCandidate,
} from '@wadeck-app/machine-core';
import { renameWithRetry, writeFileAtomic } from './fsutil.js';

// The files of the audit log rotation (audit-rotation.md): where the segments live, how a rotation and a migration are written so that a crash
// never loses or duplicates an entry, and the whole-set verification behind `machine audit verify`. The rules (names, cut, seals, junctions) are
// the pure functions of machine-core (auditSegments.ts); this file only reads and writes.

export interface AuditLayout {
  /** The active segment, `<configDir>/audit.log` or `<configDir>/wake-audit.log`. */
  file: string;
  /** `audit` or `wake-audit`: the file name without `.log`, the prefix of the archive names. */
  prefix: string;
  /** `<configDir>/<prefix>-archive/` (ROT-3, ROT-12). */
  archiveDir: string;
}

export function auditLayout(file: string): AuditLayout {
  const name = basename(file);
  const prefix = name.endsWith('.log') ? name.slice(0, -4) : name;
  return { file, prefix, archiveDir: join(dirname(file), `${prefix}-archive`) };
}

export interface ArchiveInfo {
  name: string;
  path: string;
  firstSeq: number;
  lastSeq: number;
  bytes: number;
}

/** The segments of the archive folder by `firstSeq` (never by date), and the files in it that are not segments, sidecars or the migration record. */
export function listArchives(layout: AuditLayout): { archives: ArchiveInfo[]; strays: string[] } {
  if (!existsSync(layout.archiveDir)) {
    return { archives: [], strays: [] };
  }
  const archives: ArchiveInfo[] = [];
  const strays: string[] = [];
  for (const name of readdirSync(layout.archiveDir)) {
    if (name.endsWith('.meta.json') || name.endsWith('.part') || name === 'migration.json') {
      continue;
    }
    const parsed = name.endsWith('.log') ? parseArchiveName(name, layout.prefix) : { ok: false as const };
    if (!parsed.ok) {
      strays.push(name);
      continue;
    }
    const path = join(layout.archiveDir, name);
    let bytes: number;
    try {
      bytes = statSync(path).size;
    } catch (e) {
      // Deleted between the listing of the folder and now (the daemon prunes archives past the retention): not an archive any more.
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
        continue;
      }
      throw e;
    }
    archives.push({ name, path, firstSeq: parsed.firstSeq, lastSeq: parsed.lastSeq, bytes });
  }
  archives.sort((a, b) => a.firstSeq - b.firstSeq);
  return { archives, strays };
}

/** The archives as prune candidates: the ends of each are read (two small reads), never the whole file. */
export function pruneCandidates(layout: AuditLayout): PruneCandidate[] {
  const out: PruneCandidate[] = [];
  for (const a of listArchives(layout).archives) {
    const first = parseEdge(readFirstLine(a.path));
    const last = parseEdge(readLastLine(a.path));
    if (first === null || last === null || first.seq !== a.firstSeq || last.seq !== a.lastSeq) {
      throw new Error(`${a.path} cannot be pruned: its first or last entry is not an audit entry matching its name (entries #${a.firstSeq + 1}..#${a.lastSeq + 1}). Run machine audit verify, keep a copy of the file, restore it from a backup, then prune again`);
    }
    out.push({ name: a.name, firstSeq: a.firstSeq, lastSeq: a.lastSeq, lastHash: last.hash, entries: a.lastSeq - a.firstSeq + 1, bytes: a.bytes, oldestTs: first.ts ?? 'unknown', newestTs: last.ts ?? 'unknown' });
  }
  return out;
}

/** True when the oldest retained segment does not start at entry 1: a use of an entry before it is unknowable (a prune, or a deletion by hand). */
export function historyPruned(file: string): boolean {
  const oldest = listArchives(auditLayout(file)).archives[0];
  return oldest !== undefined && oldest.firstSeq > 0;
}

export function readLines(path: string): string[] {
  const text = readFileSync(path, 'utf8');
  return text.length === 0 ? [] : text.replace(/\n$/, '').split('\n');
}

const EDGE_CHUNK = 64 * 1024;
const EDGE_MAX = 1024 * 1024;

/** The first line of a file, read from the start in chunks (never the whole file). Undefined for an empty file. */
export function readFirstLine(path: string): string | undefined {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    let data = Buffer.alloc(0);
    let pos = 0;
    while (pos < size && pos < EDGE_MAX) {
      const buf = Buffer.allocUnsafe(Math.min(EDGE_CHUNK, size - pos));
      const n = readSync(fd, buf, 0, buf.length, pos);
      if (n === 0) {
        break;
      }
      data = Buffer.concat([data, buf.subarray(0, n)]);
      pos += n;
      const idx = data.indexOf(0x0a);
      if (idx !== -1) {
        return data.toString('utf8', 0, idx);
      }
    }
    return data.length === 0 ? undefined : data.toString('utf8');
  } finally {
    closeSync(fd);
  }
}

/** The last line of a file, read from the end in chunks (never the whole file). Undefined for an empty file. */
export function readLastLine(path: string): string | undefined {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    let end = size;
    let data = Buffer.alloc(0);
    while (end > 0 && data.length < EDGE_MAX + EDGE_CHUNK) {
      const start = Math.max(0, end - EDGE_CHUNK);
      const buf = Buffer.allocUnsafe(end - start);
      const n = readSync(fd, buf, 0, buf.length, start);
      data = Buffer.concat([buf.subarray(0, n), data]);
      end = start;
      const body = data.length > 0 && data[data.length - 1] === 0x0a ? data.subarray(0, data.length - 1) : data;
      const idx = body.lastIndexOf(0x0a);
      if (idx !== -1) {
        return body.toString('utf8', idx + 1);
      }
    }
    const body = data.length > 0 && data[data.length - 1] === 0x0a ? data.subarray(0, data.length - 1) : data;
    return body.length === 0 ? undefined : body.toString('utf8');
  } finally {
    closeSync(fd);
  }
}

export interface EdgeLine {
  seq: number;
  prev: string;
  hash: string;
  ts: string | undefined;
}

/** A line read for its place in the chain: its own hash is checked against its content, nothing else. Null when it is not a valid audit line. */
export function parseEdge(line: string | undefined): EdgeLine | null {
  if (line === undefined) {
    return null;
  }
  try {
    const p = JSON.parse(line) as { seq?: unknown; prev?: unknown; entry?: unknown; hash?: unknown };
    if (typeof p !== 'object' || p === null || typeof p.seq !== 'number' || !Number.isInteger(p.seq) || p.seq < 0 || typeof p.prev !== 'string' || typeof p.hash !== 'string' || p.entry === undefined) {
      return null;
    }
    if (!auditLineHashOk(p.seq, p.prev, p.entry, p.hash)) {
      return null;
    }
    const ts = (p.entry as { ts?: unknown } | null)?.ts;
    return { seq: p.seq, prev: p.prev, hash: p.hash, ts: typeof ts === 'string' ? ts : undefined };
  } catch {
    return null;
  }
}

export const sha256Hex = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');

function removeQuietly(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // already gone
  }
}

/** A crash leaves `.part` files and `<file>.next`: they hold nothing that is not in the log, the work is redone. */
export function cleanLeftovers(layout: AuditLayout): string[] {
  const removed: string[] = [];
  if (existsSync(layout.archiveDir)) {
    for (const name of readdirSync(layout.archiveDir)) {
      if (name.endsWith('.part') || name.endsWith('.tmp')) {
        removeQuietly(join(layout.archiveDir, name));
        removed.push(name);
      }
    }
  }
  const next = `${layout.file}.next`;
  if (existsSync(next)) {
    removeQuietly(next);
    removed.push(basename(next));
  }
  return removed;
}

/** What a sidecar holds (ROT-10): informative counts of an archive, never trusted for a decision. */
export interface Sidecar {
  v: 1;
  entries: number;
  rows: number;
  other: number;
  damaged: number;
  bytes: number;
}

export function sidecarOf(lines: readonly string[]): Sidecar {
  let rows = 0;
  let other = 0;
  let damaged = 0;
  let bytes = 0;
  for (const l of lines) {
    bytes += Buffer.byteLength(l) + 1;
    const c = classifyAuditLine(l);
    if (c === 'row') {
      rows += 1;
    } else if (c === 'other') {
      other += 1;
    } else {
      damaged += 1;
    }
  }
  return { v: 1, entries: lines.length, rows, other, damaged, bytes };
}

export function readSidecar(archive: ArchiveInfo): Sidecar | undefined {
  try {
    const s = JSON.parse(readFileSync(`${archive.path}.meta.json`, 'utf8')) as Partial<Sidecar>;
    if (s.v !== 1 || ![s.entries, s.rows, s.other, s.damaged, s.bytes].every((n) => typeof n === 'number' && Number.isInteger(n) && n >= 0)) {
      return undefined;
    }
    return s as Sidecar;
  } catch {
    return undefined;
  }
}

const linesText = (lines: readonly string[]): string => `${lines.join('\n')}\n`;

export interface RotationStepHook {
  /** Called BEFORE step n (1..6) of a rotation; a test throws to simulate a crash there. */
  (step: number): void;
}

export interface RotationResult {
  archiveName: string;
  firstSeq: number;
  lastSeq: number;
  lastHash: string;
  entries: number;
  bytes: number;
}

/**
 * Steps 1 to 5 of ROT-2/4.3 (the sixth, the `audit-rotated` entry, belongs to the writer that holds the chain head). `audit.log` is complete and valid
 * until the atomic rename of step 5. Throws with the cause and the fix when the log cannot be cut.
 */
export function rotateFiles(layout: AuditLayout, lines: readonly string[], options: { keepTailLines?: number; hook?: RotationStepHook } = {}): RotationResult {
  const hook = options.hook ?? (() => undefined);
  const plan = planRotation(lines, { prefix: layout.prefix, ...(options.keepTailLines !== undefined ? { keepTailLines: options.keepTailLines } : {}) });
  if (!plan.ok) {
    throw new Error(`${layout.file} cannot be rotated: ${plan.message}`);
  }
  const final = join(layout.archiveDir, plan.archiveName);
  const sidecarFinal = join(layout.archiveDir, archiveSidecarName(plan.archiveFirstSeq, plan.archiveLastSeq, layout.prefix));
  hook(1);
  writeFileAtomic(`${final}.part`, linesText(plan.archive), 0o600);
  hook(2);
  writeFileAtomic(`${sidecarFinal}.part`, `${JSON.stringify(sidecarOf(plan.archive))}\n`, 0o600);
  hook(3);
  writeFileAtomic(`${layout.file}.next`, linesText(plan.kept), 0o600);
  hook(4);
  renameWithRetry(`${final}.part`, final);
  renameWithRetry(`${sidecarFinal}.part`, sidecarFinal);
  hook(5);
  renameWithRetry(`${layout.file}.next`, layout.file);
  return { archiveName: plan.archiveName, firstSeq: plan.archiveFirstSeq, lastSeq: plan.archiveLastSeq, lastHash: plan.archiveLastHash, entries: plan.archiveEntries, bytes: plan.archiveBytes };
}

/** Crash between steps 4 and 5: the newest archive and the active file overlap. Completes step 5: the active file keeps only what follows the archive. */
export function completeOverlap(layout: AuditLayout, lines: readonly string[], newest: { name: string; lastSeq: number; lastHash: string }, firstSeq: number): string[] {
  const idx = newest.lastSeq - firstSeq;
  const at = parseEdge(lines[idx]);
  if (at === null || at.seq !== newest.lastSeq || at.hash !== newest.lastHash) {
    throw new Error(`${layout.file} and ${newest.name} overlap but do not agree: entry #${newest.lastSeq + 1} of the active file is not the last entry of ${newest.name}. One of the two was edited or replaced. Keep a copy of both for the investigation, then restore the audit folder from a backup`);
  }
  const kept = lines.slice(idx + 1);
  writeFileAtomic(layout.file, kept.length === 0 ? '' : linesText(kept), 0o600);
  return kept;
}

export interface MigrationRecord {
  v: 1;
  at: string;
  originalBytes: number;
  originalSha256: string;
  originalEntries: number;
  pieces: { name: string; bytes: number }[];
  completed: boolean;
}

export const migrationFile = (layout: AuditLayout): string => join(layout.archiveDir, 'migration.json');

export function readMigrationRecord(layout: AuditLayout): MigrationRecord | undefined {
  const path = migrationFile(layout);
  if (!existsSync(path)) {
    return undefined;
  }
  try {
    const r = JSON.parse(readFileSync(path, 'utf8')) as Partial<MigrationRecord>;
    if (r.v !== 1 || typeof r.originalSha256 !== 'string' || typeof r.originalEntries !== 'number' || !Array.isArray(r.pieces)) {
      throw new Error('unexpected shape');
    }
    return r as MigrationRecord;
  } catch (e) {
    throw new Error(`${path} is damaged (${(e as Error).message}): it records a migration of ${layout.file} into segments. Keep a copy of the folder ${layout.archiveDir}, then verify it with machine audit verify; delete ${path} only when verify is clean`);
  }
}

export function writeMigrationRecord(layout: AuditLayout, record: MigrationRecord): void {
  writeFileAtomic(migrationFile(layout), `${JSON.stringify(record, null, 2)}\n`, 0o600);
}

export type MigrationPlanSummary = { pieces: MigrationPiece[]; kept: string[]; entries: number; segments: number; originalBytes: number; originalSha256: string };

/** The plan of the migration of `layout.file`, nothing written. The whole chain is verified first: a broken log gives an error naming the cause, and nothing is touched. */
export function planMigrationOfFile(layout: AuditLayout, options: { segmentMaxBytes?: number; keepTailLines?: number } = {}): { ok: true; plan: MigrationPlanSummary } | { ok: false; message: string } {
  const raw = readFileSync(layout.file);
  const text = raw.toString('utf8');
  const lines = text.length === 0 ? [] : text.replace(/\n$/, '').split('\n');
  const plan = planMigration(lines, { prefix: layout.prefix, ...(options.segmentMaxBytes !== undefined ? { maxBytes: options.segmentMaxBytes } : {}), ...(options.keepTailLines !== undefined ? { keepTailLines: options.keepTailLines } : {}) });
  if (!plan.ok) {
    return { ok: false, message: plan.message };
  }
  return { ok: true, plan: { pieces: plan.pieces, kept: plan.kept, entries: plan.entries, segments: plan.segments, originalBytes: raw.length, originalSha256: sha256Hex(raw) } };
}

export interface MigrationStepHook {
  /** Called BEFORE step n (1..5) of ROT-13; a test throws to simulate a crash there. */
  (step: number): void;
}

/** Steps 2 to 5 of the migration (section 8): the original is copied out, and only the last atomic rename changes it. The `audit-migrated` entry is the writer's. */
export function migrateFiles(layout: AuditLayout, plan: MigrationPlanSummary, now: Date, hook: MigrationStepHook = () => undefined): MigrationRecord {
  hook(1);
  for (const piece of plan.pieces) writeFileAtomic(join(layout.archiveDir, `${piece.name}.part`), linesText(piece.lines), 0o600);
  for (const piece of plan.pieces) writeFileAtomic(join(layout.archiveDir, `${archiveSidecarName(piece.firstSeq, piece.lastSeq, layout.prefix)}.part`), `${JSON.stringify(sidecarOf(piece.lines))}\n`, 0o600);
  hook(2);
  writeFileAtomic(`${layout.file}.next`, plan.kept.length === 0 ? '' : linesText(plan.kept), 0o600);
  hook(3);
  const record: MigrationRecord = {
    v: 1,
    at: now.toISOString(),
    originalBytes: plan.originalBytes,
    originalSha256: plan.originalSha256,
    originalEntries: plan.entries,
    pieces: plan.pieces.map((p) => ({ name: p.name, bytes: p.bytes })),
    completed: false,
  };
  writeMigrationRecord(layout, record);
  hook(4);
  for (const piece of plan.pieces) {
    renameWithRetry(join(layout.archiveDir, `${piece.name}.part`), join(layout.archiveDir, piece.name));
    const side = archiveSidecarName(piece.firstSeq, piece.lastSeq, layout.prefix);
    renameWithRetry(join(layout.archiveDir, `${side}.part`), join(layout.archiveDir, side));
  }
  hook(5);
  renameWithRetry(`${layout.file}.next`, layout.file);
  return record;
}

// ------------------------------------------------------------------------------------------------------------ status line

export interface AuditStatusView {
  /** The line of `machine status`, then the warning line when one applies (at most two lines). */
  lines: string[];
  document: { activeBytes: number; archives: number; archiveBytes: number; pastRetention: number; warnings: string[] };
}

const sizeText = (bytes: number): string => (bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MiB` : `${(bytes / 1024).toFixed(1)} KiB`);

/**
 * What `machine status` says of the audit log (audit-rotation.md section 5): sizes only, from stat and the folder listing (the log is never read,
 * however big it is). A warning names the exact command: `machine audit prune --keep 20` above 20 archives, `machine audit migrate` for an
 * oversized log that was never cut into segments.
 */
export function auditStatusView(file: string, nowMs: number): AuditStatusView {
  const layout = auditLayout(file);
  const { archives } = listArchives(layout);
  const archiveBytes = archives.reduce((sum, a) => sum + a.bytes, 0);
  const activeBytes = existsSync(file) ? statSync(file).size : 0;
  const warnings: string[] = [];
  const retention = retentionWarning(archives.length, archiveBytes);
  if (retention !== null) {
    warnings.push(retention);
  }
  if (activeBytes > AUDIT_SEGMENT_MAX_BYTES && archives.length === 0) {
    warnings.push(`[warn] audit log is ${sizeText(activeBytes)}, above ${sizeText(AUDIT_SEGMENT_MAX_BYTES)} and not cut into segments: every start and every read pays for its whole size. Stop the daemon (\`machine stop\`), run \`machine audit migrate\` (add --dry-run to see the plan first; no line is rewritten), then start it again. The daemon also migrates it by itself at its next start`);
  }
  const past = pastRetentionArchives(archives, nowMs, AUDIT_RETENTION_DAYS);
  if (past.length > 0) {
    warnings.push(`[warn] audit: ${past.length} archive${past.length === 1 ? '' : 's'} older than ${AUDIT_RETENTION_DAYS} days ${past.length === 1 ? 'is' : 'are'} still in ${layout.archiveDir} (the oldest ends ${past[0]?.ts}): the daemon deletes ${past.length === 1 ? 'it' : 'them'} at its next start, after a rotation or within 24 h of activity. If the daemon is not running, start it (\`machine daemon\`); if ${past.length === 1 ? 'it stays' : 'they stay'} while it runs, its log names the file and the cause (a file in use on Windows, for example)`);
  }
  const document = { activeBytes, archives: archives.length, archiveBytes, pastRetention: past.length, warnings: warnings.map((w) => w.replace(/^\[warn\] /, '')) };
  if (!existsSync(file) && archives.length === 0) {
    return { lines: ['audit log: none yet (it is created by the first request the daemon handles)'], document };
  }
  return { lines: [`audit log: active ${sizeText(activeBytes)}, ${archives.length} archived segment${archives.length === 1 ? '' : 's'} (${sizeText(archiveBytes)} total)`, ...warnings], document };
}

// ------------------------------------------------------------------------------------------------------------ verification

export interface AuditFilesResult {
  ok: boolean;
  problems: AuditSegmentProblem[];
  warnings: string[];
  /** Facts that are not problems (shown as `[info]`). */
  infos: string[];
  segments: { name: string; ok: boolean; entries: number; firstSeq?: number; lastSeq?: number }[];
  totalEntries: number;
}

/**
 * `machine audit verify` (ROT-7): every retained segment in full, oldest first, then the junctions, the seals against the files and the lost head.
 * Read-only. A stray file of the archive folder is a warning; a segment that does not verify is a failure naming the file and the entry.
 */
export function verifyAuditFiles(file: string, options: { only?: 'active' | number; /** Test seam: called once the archives are listed, before the first is read. */ onListed?: () => void } = {}): AuditFilesResult {
  const layout = auditLayout(file);
  const { archives, strays } = listArchives(layout);
  const warnings = strays.map((s) => `${join(layout.archiveDir, s)} is not an audit segment, a sidecar or the migration record: it is ignored. Move it out of the archive folder if it is not yours`);
  const wanted = options.only === 'active' ? [] : options.only === undefined ? archives : archives.filter((a) => a.firstSeq === options.only);
  if (typeof options.only === 'number' && wanted.length === 0) {
    return { ok: false, problems: [{ kind: 'name', segment: `${layout.prefix}.${options.only}`, message: `no archive starts at entry seq ${options.only}: machine audit verify lists the segments, the first number of each name is the one to give` }], warnings, infos: [], segments: [], totalEntries: 0 };
  }
  options.onListed?.();
  // D-7-8: the daemon deletes archives older than the retention. One deleted after the listing is the end of the history, said as an [info], never a failure.
  // Any other read error is a failure that names the file.
  const infos: string[] = [];
  const inputs: { name: string; lines: string[] }[] = [];
  for (const a of wanted) {
    try {
      inputs.push({ name: a.name, lines: readLines(a.path) });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
        infos.push(`${a.path} was pruned during the read (it is older than the retention): it is not part of this verification. Run \`machine audit verify\` again to verify the archives that remain`);
        continue;
      }
      throw new Error(`cannot read ${a.path}: ${(e as Error).message}`);
    }
  }
  const hasActive = existsSync(file);
  if (hasActive && options.only !== undefined && typeof options.only === 'number') {
    // One archive alone: no active file in the set, the junction to its neighbours is not checked.
  } else if (hasActive) {
    inputs.push({ name: basename(file), lines: readLines(file) });
  }
  const set = verifyAuditSegments(inputs, { prefix: layout.prefix });
  for (const w of set.warnings) warnings.push(w.message);
  if (hasActive && (options.only === undefined || options.only === 'active')) {
    warnings.push('the chain cannot show a cut at the END of the newest segment (T-27): an entry removed from the tail leaves no trace here');
  }
  return { ok: set.ok, problems: set.problems, warnings, infos: [...infos, ...set.infos.map((i) => i.message)], segments: set.segments, totalEntries: set.totalEntries };
}

/**
 * The archives (never the newest: it is never deleted) whose last entry is older than `days`, oldest first, with that time. Only the last line of each
 * is read. An archive whose last line cannot be read is not counted (the daemon sweep warns about it with its path).
 */
export function pastRetentionArchives(archives: readonly ArchiveInfo[], nowMs: number, days: number): { name: string; ts: string }[] {
  const out: { name: string; ts: string }[] = [];
  for (const a of archives.slice(0, -1)) {
    let ts: string | undefined;
    try {
      ts = parseEdge(readLastLine(a.path))?.ts;
    } catch {
      continue;
    }
    const ms = ts === undefined ? Number.NaN : Date.parse(ts);
    if (Number.isFinite(ms) && ms < nowMs - days * 86_400_000) {
      out.push({ name: a.name, ts: ts as string });
    }
  }
  return out;
}
