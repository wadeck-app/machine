import { GENESIS_HASH, appendAudit, auditLineHashOk } from './audit.js';

// Audit log rotation (ROT-1..ROT-14, spec audit-rotation.md), pure part: names, cut rule, seal entries and chain
// verification across segments. No file system, no clock: the caller reads and writes the files. The hashing is the one
// of audit.ts (appendAudit, auditLineHashOk): a rotated chain is the same chain cut at a line boundary, no line is re-hashed.

/** ROT-1: a segment is cut when the active file would grow above this. */
export const AUDIT_SEGMENT_MAX_BYTES = 4 * 1024 * 1024;
/** ROT-2: the newest lines stay in the active file (the idle-suspend script reads `tail -n 2000`). */
export const AUDIT_KEEP_TAIL_LINES = 2000;
/** ROT-2: the kept tail is bounded to this many bytes (fewer lines are kept when 2000 lines are larger). */
export const AUDIT_KEEP_TAIL_MAX_BYTES = 1024 * 1024;
/** ROT-4: above this many archives a warning is shown; nothing is ever deleted by the daemon (ROT-6). */
export const AUDIT_ARCHIVE_WARN_SEGMENTS = 20;

const SEQ_DIGITS = 10;
const MAX_SEQ = 10 ** SEQ_DIGITS - 1;
const HEX64 = /^[0-9a-f]{64}$/;
const MIB = 1024 * 1024;

function isCount(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 0;
}

function checkPrefix(prefix: string): void {
  if (!/^[a-z][a-z-]*$/.test(prefix)) {
    throw new Error(`audit segment prefix "${prefix}" is invalid: use lower case letters and "-" (for example "audit" or "wake-audit")`);
  }
}

function lineBytes(line: string): number {
  return Buffer.byteLength(line) + 1;
}

// ---------------------------------------------------------------- names (ROT-3)

/** `audit.<firstSeq>-<lastSeq>.log`, both 10 digits zero-padded: the lexicographic order is the numeric order. */
export function archiveName(firstSeq: number, lastSeq: number, prefix = 'audit'): string {
  checkPrefix(prefix);
  if (!isCount(firstSeq) || firstSeq > MAX_SEQ) {
    throw new Error(`archive firstSeq ${String(firstSeq)} is invalid: it must be an integer from 0 to ${MAX_SEQ}`);
  }
  if (!isCount(lastSeq) || lastSeq > MAX_SEQ || lastSeq < firstSeq) {
    throw new Error(`archive lastSeq ${String(lastSeq)} is invalid: it must be an integer from firstSeq (${firstSeq}) to ${MAX_SEQ}`);
  }
  return `${prefix}.${String(firstSeq).padStart(SEQ_DIGITS, '0')}-${String(lastSeq).padStart(SEQ_DIGITS, '0')}.log`;
}

/** Counts of an archive for the unfiltered total (ROT-10): informative, never trusted for a decision. */
export function archiveSidecarName(firstSeq: number, lastSeq: number, prefix = 'audit'): string {
  return `${archiveName(firstSeq, lastSeq, prefix)}.meta.json`;
}

export type ParsedArchiveName = { ok: true; firstSeq: number; lastSeq: number } | { ok: false; message: string };

export function parseArchiveName(name: string, prefix = 'audit'): ParsedArchiveName {
  checkPrefix(prefix);
  const m = new RegExp(`^${prefix}\\.(\\d{${SEQ_DIGITS}})-(\\d{${SEQ_DIGITS}})\\.log$`).exec(name);
  if (!m) {
    return { ok: false, message: `"${name}" is not an audit segment name: expected ${prefix}.<firstSeq>-<lastSeq>.log with both numbers on ${SEQ_DIGITS} digits (for example ${prefix}.0000000000-0000010407.log). Move the file out of the archive folder if it is not a segment` };
  }
  const firstSeq = Number(m[1]);
  const lastSeq = Number(m[2]);
  if (lastSeq < firstSeq) {
    return { ok: false, message: `"${name}" has lastSeq ${lastSeq} before firstSeq ${firstSeq}: the name is wrong. Rename it to the range its entries really cover, or restore the file from a backup` };
  }
  return { ok: true, firstSeq, lastSeq };
}

// ---------------------------------------------------------------- lines

type ParsedLine = { seq: number; prev: string; entry: unknown; hash: string };

function parseLine(line: string | undefined): ParsedLine | null {
  if (line === undefined) {
    return null;
  }
  let p: { seq?: unknown; prev?: unknown; entry?: unknown; hash?: unknown };
  try {
    p = JSON.parse(line) as typeof p;
  } catch {
    return null;
  }
  if (typeof p !== 'object' || p === null || !isCount(p.seq) || typeof p.prev !== 'string' || typeof p.hash !== 'string' || p.entry === undefined) {
    return null;
  }
  return { seq: p.seq, prev: p.prev, entry: p.entry, hash: p.hash };
}

// ---------------------------------------------------------------- rotation trigger and cut (ROT-1, ROT-2)

/** True when appending a line of `incomingBytes` would take the active file above the segment limit. */
export function shouldRotate(sizeBytes: number, incomingBytes: number): boolean {
  if (!isCount(sizeBytes)) {
    throw new Error(`active audit file size ${String(sizeBytes)} is invalid: it must be a count of bytes (integer, 0 or more)`);
  }
  if (!isCount(incomingBytes)) {
    throw new Error(`incoming audit line size ${String(incomingBytes)} is invalid: it must be a count of bytes (integer, 0 or more)`);
  }
  return sizeBytes + incomingBytes > AUDIT_SEGMENT_MAX_BYTES;
}

export type CutOptions = { keepTailLines?: number; keepTailMaxBytes?: number; prefix?: string };

/** How many of the newest lines stay in the active file: at most `keepTailLines`, at most `keepTailMaxBytes`, at least one (the chain head must stay readable). */
function keptCount(lines: readonly string[], keepTailLines: number, keepTailMaxBytes: number): number {
  let n = 0;
  let bytes = 0;
  for (let i = lines.length - 1; i >= 0 && n < keepTailLines; i--) {
    const b = lineBytes(lines[i] as string);
    if (n > 0 && bytes + b > keepTailMaxBytes) {
      break;
    }
    bytes += b;
    n++;
  }
  return n;
}

export type RotationPlan =
  | {
      ok: true;
      /** Lines to write to the archive file, in order. */
      archive: string[];
      /** Lines the new active file keeps, in order. */
      kept: string[];
      archiveName: string;
      archiveFirstSeq: number;
      archiveLastSeq: number;
      archiveLastHash: string;
      archiveEntries: number;
      archiveBytes: number;
      keptFirstSeq: number;
      keptBytes: number;
    }
  | { ok: false; message: string };

/** Cut rule: the archive gets every line except the newest ones, cut at a line boundary; no line is changed. Only the cut lines are parsed: the full check is `verifySegment`. */
export function planRotation(lines: readonly string[], options: CutOptions = {}): RotationPlan {
  const keepTailLines = options.keepTailLines ?? AUDIT_KEEP_TAIL_LINES;
  const keepTailMaxBytes = options.keepTailMaxBytes ?? AUDIT_KEEP_TAIL_MAX_BYTES;
  const prefix = options.prefix ?? 'audit';
  if (!isCount(keepTailLines) || keepTailLines < 1) {
    throw new Error(`keepTailLines ${String(keepTailLines)} is invalid: it must be an integer of 1 or more`);
  }
  if (!isCount(keepTailMaxBytes) || keepTailMaxBytes < 1) {
    throw new Error(`keepTailMaxBytes ${String(keepTailMaxBytes)} is invalid: it must be an integer of 1 or more`);
  }
  if (lines.length <= keepTailLines) {
    return { ok: false, message: `the active audit file holds ${lines.length} lines, not more than the ${keepTailLines} lines kept in it: there is nothing to archive yet. Rotate when the file is above ${AUDIT_SEGMENT_MAX_BYTES} bytes and holds more than ${keepTailLines} lines` };
  }
  const keep = keptCount(lines, keepTailLines, keepTailMaxBytes);
  const cut = lines.length - keep;
  const first = parseLine(lines[0]);
  if (!first) {
    return { ok: false, message: 'line 1 of the active audit file is not a valid audit entry: the log was edited or damaged. Do not rotate; run machine audit verify, keep a copy of the file, then restore it from a backup' };
  }
  const lastArchived = parseLine(lines[cut - 1]);
  if (!lastArchived) {
    return { ok: false, message: `line ${cut} of the active audit file (the last line to archive) is not a valid audit entry: the log was edited or damaged. Do not rotate; run machine audit verify and keep a copy of the file` };
  }
  const firstKept = parseLine(lines[cut]);
  if (!firstKept) {
    return { ok: false, message: `line ${cut + 1} of the active audit file (the first line kept) is not a valid audit entry: the log was edited or damaged. Do not rotate; run machine audit verify and keep a copy of the file` };
  }
  if (firstKept.seq !== lastArchived.seq + 1 || firstKept.prev !== lastArchived.hash) {
    return { ok: false, message: `the active audit file does not continue at line ${cut + 1} (entry #${firstKept.seq + 1} does not follow entry #${lastArchived.seq + 1}): the log was edited. Do not rotate; run machine audit verify` };
  }
  const archive = lines.slice(0, cut);
  const kept = lines.slice(cut);
  return {
    ok: true,
    archive,
    kept,
    archiveName: archiveName(first.seq, lastArchived.seq, prefix),
    archiveFirstSeq: first.seq,
    archiveLastSeq: lastArchived.seq,
    archiveLastHash: lastArchived.hash,
    archiveEntries: archive.length,
    archiveBytes: archive.reduce((s, l) => s + lineBytes(l), 0),
    keptFirstSeq: firstKept.seq,
    keptBytes: kept.reduce((s, l) => s + lineBytes(l), 0),
  };
}

// ---------------------------------------------------------------- seal entries (ROT-5)

export type SealFields =
  | { event: 'audit-rotated'; archive: string; firstSeq: number; lastSeq: number; lastHash: string; entries: number; bytes: number }
  | { event: 'audit-pruned'; firstSeq: number; lastSeq: number; lastHash: string; entries: number; oldestTs: string; newestTs: string; via: string }
  | { event: 'audit-migrated'; segments: number; entries: number; originalSha256: string };

export type ChainHead = { seq: number; hash: string };

function mustHex(name: string, v: unknown): void {
  if (typeof v !== 'string' || !HEX64.test(v)) {
    throw new Error(`seal field ${name} is invalid: expected 64 lower case hex characters (a sha256)`);
  }
}

function mustCount(name: string, v: unknown): void {
  if (!isCount(v)) {
    throw new Error(`seal field ${name} is invalid: expected an integer of 0 or more, got ${String(v)}`);
  }
}

function mustText(name: string, v: unknown): void {
  if (typeof v !== 'string' || v.length === 0) {
    throw new Error(`seal field ${name} is invalid: expected a non empty text`);
  }
}

/** The chained line that seals a rotation, a prune or a migration: seq and prev continue the chain from `head` (the last line written). */
export function buildSealLine(fields: SealFields, head: ChainHead): { line: string; hash: string } {
  if (!isCount(head.seq) || typeof head.hash !== 'string' || !HEX64.test(head.hash)) {
    throw new Error(`chain head is invalid (seq ${String(head.seq)}, hash ${String(head.hash)}): a seal entry continues the last written line, so it needs its seq (integer, 0 or more) and its sha256`);
  }
  if (fields.event === 'audit-rotated') {
    mustText('archive', fields.archive);
    mustCount('firstSeq', fields.firstSeq);
    mustCount('lastSeq', fields.lastSeq);
    if (fields.lastSeq < fields.firstSeq) {
      throw new Error(`seal field lastSeq ${fields.lastSeq} is before firstSeq ${fields.firstSeq}`);
    }
    mustHex('lastHash', fields.lastHash);
    mustCount('entries', fields.entries);
    mustCount('bytes', fields.bytes);
  } else if (fields.event === 'audit-pruned') {
    mustCount('firstSeq', fields.firstSeq);
    mustCount('lastSeq', fields.lastSeq);
    if (fields.lastSeq < fields.firstSeq) {
      throw new Error(`seal field lastSeq ${fields.lastSeq} is before firstSeq ${fields.firstSeq}`);
    }
    mustHex('lastHash', fields.lastHash);
    mustCount('entries', fields.entries);
    mustText('oldestTs', fields.oldestTs);
    mustText('newestTs', fields.newestTs);
    mustText('via', fields.via);
  } else if (fields.event === 'audit-migrated') {
    mustCount('segments', fields.segments);
    mustCount('entries', fields.entries);
    mustHex('originalSha256', fields.originalSha256);
  } else {
    throw new Error(`seal event ${String((fields as { event?: unknown }).event)} is unknown: expected audit-rotated, audit-pruned or audit-migrated`);
  }
  return appendAudit({ prevHash: head.hash, seq: head.seq + 1, entry: { ...fields } });
}

// ---------------------------------------------------------------- one segment

type Seal = { event: string; [k: string]: unknown };

export type SegmentVerification =
  | { ok: true; entries: number; firstSeq: number; lastSeq: number; firstPrev: string; lastHash: string }
  | { ok: false; /** Entry number as shown to people: seq + 1. */ entry: number; /** 0-based position in the lines given. */ index: number; message: string };

type InternalVerification = SegmentVerification & { seals?: Seal[] };

function verifyInternal(lines: readonly string[], startSeq: number, startPrev: string): InternalVerification {
  if (!isCount(startSeq)) {
    throw new Error(`startSeq ${String(startSeq)} is invalid: it must be the seq of the first entry of the segment (integer, 0 or more)`);
  }
  if (typeof startPrev !== 'string' || !HEX64.test(startPrev)) {
    throw new Error(`startPrev is invalid: it must be the sha256 of the entry before the segment (GENESIS_HASH for a log that starts at entry #1)`);
  }
  let prev = startPrev;
  const seals: Seal[] = [];
  for (let i = 0; i < lines.length; i++) {
    const seq = startSeq + i;
    const entry = seq + 1;
    let raw: { seq?: unknown; prev?: unknown; entry?: unknown; hash?: unknown };
    try {
      raw = JSON.parse(lines[i] as string) as typeof raw;
    } catch {
      return { ok: false, entry, index: i, message: `audit entry #${entry} is not valid JSON: the log was edited or damaged. Keep a copy of the segment for the investigation; the entries before it are intact` };
    }
    if (typeof raw !== 'object' || raw === null || typeof raw.seq !== 'number' || typeof raw.prev !== 'string' || typeof raw.hash !== 'string' || raw.entry === undefined) {
      return { ok: false, entry, index: i, message: `audit entry #${entry} has an unexpected shape: the log was edited or damaged. Keep a copy of the segment for the investigation; the entries before it are intact` };
    }
    if (raw.seq !== seq || raw.prev !== prev) {
      return { ok: false, entry, index: i, message: `audit entry #${entry} does not follow the previous entry (an entry was deleted, reordered or inserted). Keep a copy of the segment for the investigation; the entries before it are intact` };
    }
    if (!auditLineHashOk(seq, prev, raw.entry, raw.hash)) {
      return { ok: false, entry, index: i, message: `audit entry #${entry} was modified: its content does not match its hash. Keep a copy of the segment for the investigation; the entries before it are intact` };
    }
    const e = raw.entry as { event?: unknown };
    if (typeof e === 'object' && e !== null && typeof e.event === 'string' && e.event.startsWith('audit-')) {
      seals.push(e as Seal);
    }
    prev = raw.hash;
  }
  return { ok: true, entries: lines.length, firstSeq: startSeq, lastSeq: startSeq + lines.length - 1, firstPrev: startPrev, lastHash: prev, seals };
}

/** Verify one segment from `(startSeq, startPrev)`; the defaults are the start of the log, so a whole unrotated log verifies as before. */
export function verifySegment(lines: readonly string[], options: { startSeq?: number; startPrev?: string } = {}): SegmentVerification {
  const r = verifyInternal(lines, options.startSeq ?? 0, options.startPrev ?? GENESIS_HASH);
  if (!r.ok) {
    return r;
  }
  const { seals: _seals, ...rest } = r as InternalVerification & { ok: true };
  return rest;
}

// ---------------------------------------------------------------- junctions and the whole chain

export type SegmentEnds = { name: string; firstSeq: number; lastSeq: number; firstPrev: string; lastHash: string };
export type Problem = { kind: 'entry' | 'gap' | 'overlap' | 'order' | 'junction' | 'name' | 'empty' | 'seal'; segment: string; entry?: number; message: string };

/** Does `next` continue `prev`? Null when it does; otherwise the problem, attributed to `next`. */
export function verifyJunction(
  prev: { name: string; lastSeq: number; lastHash: string; firstSeq?: number },
  next: { name: string; firstSeq: number; firstPrev: string },
): Problem | null {
  const expected = prev.lastSeq + 1;
  if (next.firstSeq === expected) {
    if (next.firstPrev === prev.lastHash) {
      return null;
    }
    return {
      kind: 'junction',
      segment: next.name,
      entry: next.firstSeq + 1,
      message: `${next.name} does not continue ${prev.name}: entry #${next.firstSeq + 1} points to another entry than the last one of ${prev.name} (entry #${prev.lastSeq + 1}). ${prev.name} was replaced, edited or cut at its end. Restore ${prev.name} from a backup and keep the current one for the investigation`,
    };
  }
  if (next.firstSeq > expected) {
    return {
      kind: 'gap',
      segment: next.name,
      entry: next.firstSeq + 1,
      message: `${next.name} starts at entry #${next.firstSeq + 1} but ${prev.name} ends at entry #${prev.lastSeq + 1}: entries #${expected + 1}..#${next.firstSeq} are missing (a segment was deleted or moved away). Restore the missing segment in the archive folder, or accept the loss with machine audit prune`,
    };
  }
  const prevFirst = prev.firstSeq;
  return {
    kind: prevFirst !== undefined && next.firstSeq < prevFirst ? 'order' : 'overlap',
    segment: next.name,
    entry: next.firstSeq + 1,
    message: prevFirst !== undefined && next.firstSeq < prevFirst
      ? `${next.name} (from entry #${next.firstSeq + 1}) is listed after ${prev.name} (from entry #${prevFirst + 1}): the segments are not in seq order. List them by firstSeq, never by date`
      : `${next.name} starts at entry #${next.firstSeq + 1} but ${prev.name} already covers up to entry #${prev.lastSeq + 1}: the two segments overlap (a copy of a segment is in the folder). Move the extra copy out of the archive folder`,
  };
}

export type SegmentInput = { name: string; lines: readonly string[] };
export type SegmentReport = { name: string; ok: boolean; entries: number; firstSeq?: number; lastSeq?: number };
export type SetWarning = { kind: 'head-missing'; message: string };
/** A fact worth saying that is not a problem: shown as `[info]`, never as a warning. */
export type SetInfo = { kind: 'older-prunes-aged-out'; message: string };
export type SegmentSetResult = {
  ok: boolean;
  problems: Problem[];
  warnings: SetWarning[];
  infos: SetInfo[];
  segments: SegmentReport[];
  totalEntries: number;
};

function asNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null;
}

/**
 * Verify an ordered list of segments (archives oldest first, then the active file, named `<prefix>.log`) as one chain.
 * Each segment is verified in full from its own first line; junctions are checked between the ends; the sealed entries
 * are compared with the files. Lost history at the head is a warning, not a failure (a suffix of a chain is a valid chain).
 */
export function verifyAuditSegments(segments: readonly SegmentInput[], options: { prefix?: string } = {}): SegmentSetResult {
  const prefix = options.prefix ?? 'audit';
  checkPrefix(prefix);
  const activeName = `${prefix}.log`;
  const problems: Problem[] = [];
  const reports: SegmentReport[] = [];
  const ends: (SegmentEnds | null)[] = [];
  const seals: Seal[] = [];
  let total = 0;

  segments.forEach((seg, idx) => {
    const isActive = seg.name === activeName;
    if (isActive && idx !== segments.length - 1) {
      problems.push({ kind: 'order', segment: seg.name, message: `${seg.name} is the active file and must come last, but ${segments.length - 1 - idx} segment(s) follow it in the list. List the archives first (by firstSeq), then ${activeName}` });
    }
    let nameRange: { firstSeq: number; lastSeq: number } | null = null;
    if (!isActive) {
      const parsed = parseArchiveName(seg.name, prefix);
      if (parsed.ok) {
        nameRange = parsed;
      } else {
        problems.push({ kind: 'name', segment: seg.name, message: parsed.message });
      }
    }
    if (seg.lines.length === 0) {
      if (!isActive) {
        problems.push({ kind: 'empty', segment: seg.name, message: `${seg.name} is empty: an archive always holds the entries of its range. Restore it from a backup, or move it out of the archive folder and run machine audit verify again` });
      }
      reports.push({ name: seg.name, ok: isActive, entries: 0 });
      ends.push(null);
      return;
    }
    const first = parseLine(seg.lines[0]);
    const r = verifyInternal(seg.lines, first ? first.seq : 0, first ? first.prev : GENESIS_HASH);
    if (!r.ok) {
      problems.push({ kind: 'entry', segment: seg.name, entry: r.entry, message: `${seg.name}: ${r.message}` });
      reports.push({ name: seg.name, ok: false, entries: 0 });
      ends.push(null);
      return;
    }
    if (nameRange && (nameRange.firstSeq !== r.firstSeq || nameRange.lastSeq !== r.lastSeq)) {
      problems.push({ kind: 'name', segment: seg.name, message: `${seg.name} is named for entries #${nameRange.firstSeq + 1}..#${nameRange.lastSeq + 1} but holds entries #${r.firstSeq + 1}..#${r.lastSeq + 1}: it was renamed, cut or replaced. Restore the original file from a backup and keep this one for the investigation` });
    }
    total += r.entries;
    reports.push({ name: seg.name, ok: true, entries: r.entries, firstSeq: r.firstSeq, lastSeq: r.lastSeq });
    ends.push({ name: seg.name, firstSeq: r.firstSeq, lastSeq: r.lastSeq, firstPrev: r.firstPrev, lastHash: r.lastHash });
    seals.push(...(r.seals ?? []));
  });

  // junctions between consecutive verified segments (an empty or broken segment has no ends to compare: it is already a problem)
  let before: SegmentEnds | null = null;
  for (const e of ends) {
    if (!e) {
      continue;
    }
    if (before) {
      const p = verifyJunction(before, e);
      if (p) {
        problems.push(p);
      }
    }
    before = e;
  }

  // sealed rotations against the files they name
  for (const s of seals) {
    if (s.event !== 'audit-rotated') {
      continue;
    }
    const name = typeof s.archive === 'string' ? s.archive : null;
    const target = name === null ? undefined : ends.find((e) => e?.name === name);
    if (!target || name === null) {
      continue;
    }
    const bad: string[] = [];
    if (asNumber(s.firstSeq) !== target.firstSeq) {
      bad.push(`firstSeq ${String(s.firstSeq)} (file: ${target.firstSeq})`);
    }
    if (asNumber(s.lastSeq) !== target.lastSeq) {
      bad.push(`lastSeq ${String(s.lastSeq)} (file: ${target.lastSeq})`);
    }
    if (s.lastHash !== target.lastHash) {
      bad.push('lastHash (the file ends with another entry)');
    }
    if (bad.length > 0) {
      problems.push({ kind: 'seal', segment: name, message: `the audit-rotated entry written when ${name} was archived disagrees with the file: ${bad.join(', ')}. The file was replaced or edited after the rotation. Restore ${name} from a backup and keep this one for the investigation` });
    }
  }

  // history lost at the head: warning only, unless an audit-pruned entry covers it
  const warnings: SetWarning[] = [];
  const infos: SetInfo[] = [];
  const head = ends.find((e): e is SegmentEnds => e !== null);
  if (head && head.firstSeq > 0) {
    const pruned = seals.filter((s) => s.event === 'audit-pruned');
    // One seal that ends exactly at the head is enough (WP A1): with a prune every day the seals of the older prunes
    // lived in archives that were pruned too, so the walk back to entry 1 must not be required.
    let cur = pruned.find((s) => s.lastHash === head.firstPrev && asNumber(s.lastSeq) === head.firstSeq - 1);
    while (cur && (asNumber(cur.firstSeq) ?? -1) > 0) {
      const wantLast = (cur.firstSeq as number) - 1;
      const older = pruned.find((s) => asNumber(s.lastSeq) === wantLast);
      if (!older) {
        infos.push({
          kind: 'older-prunes-aged-out',
          message: `entries 0..${wantLast} were pruned earlier and the audit-pruned entries that recorded it left with their own archives (older than the retention): the chain from ${head.name} on is intact and the last prune is recorded`,
        });
        break;
      }
      cur = older;
    }
    if (!cur) {
      warnings.push({
        kind: 'head-missing',
        message: `entries 0..${head.firstSeq - 1} are gone and no audit-pruned entry says why (${head.name} starts at entry #${head.firstSeq + 1}): they were deleted by hand or lost. The rest of the chain is intact; if the deletion was not yours, keep a copy of the archive folder for the investigation`,
      });
    }
  }

  return { ok: problems.length === 0, problems, warnings, infos, segments: reports, totalEntries: total };
}

// ---------------------------------------------------------------- retention (ROT-4, ROT-6)

/** The warning shown above 20 archives, or null. The daemon never deletes: the person runs `machine audit prune`. */
export function retentionWarning(archiveCount: number, archiveBytes: number): string | null {
  if (!isCount(archiveCount)) {
    throw new Error(`archive count ${String(archiveCount)} is invalid: it must be an integer of 0 or more`);
  }
  if (!isCount(archiveBytes)) {
    throw new Error(`archive bytes ${String(archiveBytes)} is invalid: it must be an integer of 0 or more`);
  }
  if (archiveCount <= AUDIT_ARCHIVE_WARN_SEGMENTS) {
    return null;
  }
  const mib = Math.round(archiveBytes / MIB);
  return `[warn] audit archive holds ${archiveCount} segments (${mib} MiB), above ${AUDIT_ARCHIVE_WARN_SEGMENTS}: older history can be removed with machine audit prune --keep ${AUDIT_ARCHIVE_WARN_SEGMENTS} (it is recorded in the log)`;
}

export type PruneCandidate = {
  name: string;
  firstSeq: number;
  lastSeq: number;
  lastHash: string;
  entries: number;
  bytes: number;
  oldestTs: string;
  newestTs: string;
};

export type PrunePlan =
  | {
      ok: true;
      delete: PruneCandidate[];
      keep: PruneCandidate[];
      deleteBytes: number;
      /** The files to remove (archive then its sidecar, oldest first). */
      files: string[];
      /** The ONE entry to write BEFORE deleting; null when there is nothing to prune. */
      seal: Extract<SealFields, { event: 'audit-pruned' }> | null;
      /** Order of operations: the entry is chained and durable first, so a crash leaves files and an entry, never a silent loss. */
      steps: ('write-audit-pruned-entry' | 'delete-archives-and-sidecars')[];
    }
  | { ok: false; message: string };

/** `machine audit prune --keep n`: delete the oldest archives, keep the newest n. Never by clock: by firstSeq. */
export function planPrune(archives: readonly PruneCandidate[], keep: number, via: string): PrunePlan {
  if (!Number.isInteger(keep) || keep < 1) {
    return { ok: false, message: `--keep ${String(keep)} is invalid: give the number of newest archives to keep, an integer of 1 or more (for example --keep ${AUDIT_ARCHIVE_WARN_SEGMENTS}). There is no default: pruning loses history` };
  }
  const sorted = [...archives].sort((a, b) => a.firstSeq - b.firstSeq);
  if (sorted.length <= keep) {
    return { ok: true, delete: [], keep: sorted, deleteBytes: 0, files: [], seal: null, steps: [] };
  }
  const del = sorted.slice(0, sorted.length - keep);
  const kept = sorted.slice(sorted.length - keep);
  const checked = [...del, ...(kept[0] ? [kept[0]] : [])];
  for (let i = 1; i < checked.length; i++) {
    const a = checked[i - 1] as PruneCandidate;
    const b = checked[i] as PruneCandidate;
    if (b.firstSeq !== a.lastSeq + 1) {
      return { ok: false, message: `nothing was pruned: ${a.name} and ${b.name} are not contiguous (entries #${a.lastSeq + 2}..#${b.firstSeq} are missing), so one audit-pruned entry cannot describe the deleted range. Run machine audit verify, restore the missing segment, then prune again` };
    }
  }
  const lastDeleted = del[del.length - 1] as PruneCandidate;
  const firstDeleted = del[0] as PruneCandidate;
  return {
    ok: true,
    delete: del,
    keep: kept,
    deleteBytes: del.reduce((s, a) => s + a.bytes, 0),
    files: del.flatMap((a) => [a.name, `${a.name}.meta.json`]),
    seal: {
      event: 'audit-pruned',
      firstSeq: firstDeleted.firstSeq,
      lastSeq: lastDeleted.lastSeq,
      lastHash: lastDeleted.lastHash,
      entries: del.reduce((s, a) => s + a.entries, 0),
      oldestTs: firstDeleted.oldestTs,
      newestTs: lastDeleted.newestTs,
      via,
    },
    steps: ['write-audit-pruned-entry', 'delete-archives-and-sidecars'],
  };
}

// ---------------------------------------------------------------- age based prune (D-7-2..D-7-5, D-7-11, D-7-15, D-7-16)

/** D-7-2: archives whose newest entry is older than this many days are deleted by the daemon. Per archive, never per entry (Q-A1). */
export const AUDIT_RETENTION_DAYS = 90;
/** D-7-16: a sweep that deletes more archives than this is unusual (a rotation produces about one archive a day at most, a sweep removes the one that aged out). */
export const AUDIT_USUAL_SWEEP_ARCHIVES = 2;
/** D-7-16: a sweep that removes more days of history than this is unusual. */
export const AUDIT_USUAL_SWEEP_SPAN_DAYS = 7;

const DAY_MS = 86_400_000;

export type AgePruneOptions = {
  /** The clock of the daemon (epoch ms). */
  nowMs: number;
  /** The `ts` (epoch ms) of the newest entry of the whole log (the active file included): the clock guard compares the clock with it. */
  newestEntryMs: number;
  days: number;
  /** The archive folder, only to name the files in messages. */
  archiveDir: string;
  via: string;
};

export type AgePrunePlan =
  | {
      ok: true;
      delete: PruneCandidate[];
      keep: PruneCandidate[];
      deleteBytes: number;
      files: string[];
      seal: Extract<SealFields, { event: 'audit-pruned' }> | null;
      steps: ('write-audit-pruned-entry' | 'delete-archives-and-sidecars')[];
      /** Why something that could have been deleted was not (each names the path, the command to run and what is kept). Never silent. */
      warnings: string[];
      /** Set when the sweep removes more than usual (D-7-16): the [warn] to log. Null when usual or when nothing is deleted. */
      unusual: string | null;
    }
  | { ok: false; message: string };

function tsMs(text: string): number | null {
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * The age based prune: the OLDEST CONTIGUOUS PREFIX of archives whose last entry (`newestTs`) is older than `days`, one seal for the range.
 * Never the active file (not a candidate) and never the newest archive (opening the log needs it). Age is the `ts` of the last entry, never
 * the mtime or the name. Nothing is deleted when: the clock is earlier than the newest entry of the log (clock set back), an archive is
 * not contiguous with the next one (a gap: restore it first), or an archive has no readable `ts` (the run stops before it).
 * A clock set far FORWARD cannot be detected without a trusted time (Q-R1, accepted): the size guard `unusual` makes it visible.
 */
export function planAgePrune(archives: readonly PruneCandidate[], options: AgePruneOptions): AgePrunePlan {
  const { nowMs, newestEntryMs, days, archiveDir, via } = options;
  if (!Number.isInteger(days) || days < 1) {
    return { ok: false, message: `retention ${String(days)} days is invalid: it must be a whole number of days, 1 or more (the default is ${AUDIT_RETENTION_DAYS})` };
  }
  if (!Number.isFinite(nowMs)) {
    return { ok: false, message: `the clock value ${String(nowMs)} is invalid: it must be a time in milliseconds. Check the system date, then run \`machine status\`` };
  }
  if (!Number.isFinite(newestEntryMs)) {
    return { ok: false, message: `the time of the newest audit entry ${String(newestEntryMs)} is invalid: it must be a time in milliseconds` };
  }
  const sorted = [...archives].sort((a, b) => a.firstSeq - b.firstSeq);
  const nothing = (warnings: string[]): AgePrunePlan => ({ ok: true, delete: [], keep: sorted, deleteBytes: 0, files: [], seal: null, steps: [], warnings, unusual: null });
  const path = (a: PruneCandidate): string => `${archiveDir}/${a.name}`;
  if (sorted.length < 2) {
    return nothing([]);
  }

  // Clock guard: the clock is earlier than something already written, so it was set back; every age computed from it is wrong.
  let newestSeen = newestEntryMs;
  for (const a of sorted) newestSeen = Math.max(newestSeen, tsMs(a.newestTs) ?? Number.NEGATIVE_INFINITY);
  if (nowMs < newestSeen) {
    return nothing([`the clock (${new Date(nowMs).toISOString()}) is earlier than the newest audit entry (${new Date(newestSeen).toISOString()}): the system date was probably set back, so the age of the archives in ${archiveDir} cannot be trusted and nothing was deleted (all ${sorted.length} archives kept). Fix the system date; the sweep runs again by itself, and \`machine audit verify\` checks the log`]);
  }

  const cutoff = nowMs - days * DAY_MS;
  const warnings: string[] = [];
  // The newest archive is never a candidate.
  const candidates = sorted.slice(0, -1);
  const run: PruneCandidate[] = [];
  for (const a of candidates) {
    const ms = tsMs(a.newestTs);
    if (ms === null) {
      warnings.push(`the last entry of ${path(a)} has no readable time (${JSON.stringify(a.newestTs)}): it is kept, with every archive after it, whatever its age. Check it with \`machine audit verify --segment ${a.firstSeq}\`; it is deleted by the next sweep once it reads`);
      break;
    }
    if (ms >= cutoff) {
      break;
    }
    run.push(a);
  }
  if (run.length === 0) {
    return nothing(warnings);
  }

  // The deleted run and the archive after it must be contiguous: one audit-pruned entry cannot describe a range with a hole.
  const next = sorted[run.length] as PruneCandidate;
  const chain = [...run, next];
  for (let i = 1; i < chain.length; i++) {
    const a = chain[i - 1] as PruneCandidate;
    const b = chain[i] as PruneCandidate;
    if (b.firstSeq !== a.lastSeq + 1) {
      return nothing([...warnings, `${path(a)} and ${path(b)} are not contiguous (entries #${a.lastSeq + 2}..#${b.firstSeq} are missing), so the archives past the retention cannot be sealed as one range: nothing was deleted (all ${sorted.length} archives kept). Restore the missing archive in ${archiveDir}, then run \`machine audit verify\`; the sweep runs again by itself`]);
    }
  }

  const first = run[0] as PruneCandidate;
  const last = run[run.length - 1] as PruneCandidate;
  const kept = sorted.slice(run.length);
  const spanFrom = tsMs(first.oldestTs);
  const spanTo = tsMs(last.newestTs);
  const spanDays = spanFrom === null || spanTo === null ? null : (spanTo - spanFrom) / DAY_MS;
  const entries = run.reduce((n, a) => n + a.entries, 0);
  const tooMany = run.length > AUDIT_USUAL_SWEEP_ARCHIVES;
  const tooLong = spanDays !== null && spanDays > AUDIT_USUAL_SWEEP_SPAN_DAYS;
  const unusual = tooMany || tooLong
    ? `a sweep removed more than usual: ${run.length} archives (#${first.firstSeq + 1}..#${last.lastSeq + 1}, ${entries} entries, ${first.oldestTs} .. ${last.newestTs}${spanDays === null ? '' : `, about ${Math.round(spanDays)} days of history`}) from ${archiveDir}. Usual is at most ${AUDIT_USUAL_SWEEP_ARCHIVES} archives and ${AUDIT_USUAL_SWEEP_SPAN_DAYS} days. It is normal after the daemon was stopped for a long time; otherwise the system clock may be set too far ahead: check the date, then run \`machine log --all\` (the removal is recorded there as an audit-pruned entry)`
    : null;
  return {
    ok: true,
    delete: run,
    keep: kept,
    deleteBytes: run.reduce((n, a) => n + a.bytes, 0),
    files: run.flatMap((a) => [a.name, `${a.name}.meta.json`]),
    seal: { event: 'audit-pruned', firstSeq: first.firstSeq, lastSeq: last.lastSeq, lastHash: last.lastHash, entries, oldestTs: first.oldestTs, newestTs: last.newestTs, via },
    steps: ['write-audit-pruned-entry', 'delete-archives-and-sidecars'],
    warnings,
    unusual,
  };
}

// ---------------------------------------------------------------- migration cut (ROT-13)

export type MigrationPiece = { name: string; firstSeq: number; lastSeq: number; lastHash: string; entries: number; bytes: number; lines: string[] };
export type MigrationPlan =
  | { ok: true; pieces: MigrationPiece[]; kept: string[]; entries: number; segments: number }
  | { ok: false; message: string };

/** Cut an existing single log into pieces of at most `maxBytes` (line boundaries, no re-hash), the newest lines staying active. The whole chain is verified first: a broken log is never migrated. */
export function planMigration(lines: readonly string[], options: CutOptions & { maxBytes?: number } = {}): MigrationPlan {
  const maxBytes = options.maxBytes ?? AUDIT_SEGMENT_MAX_BYTES;
  const keepTailLines = options.keepTailLines ?? AUDIT_KEEP_TAIL_LINES;
  const keepTailMaxBytes = options.keepTailMaxBytes ?? AUDIT_KEEP_TAIL_MAX_BYTES;
  const prefix = options.prefix ?? 'audit';
  if (!isCount(maxBytes) || maxBytes < 1) {
    throw new Error(`maxBytes ${String(maxBytes)} is invalid: it must be an integer of 1 or more`);
  }
  if (lines.length <= keepTailLines) {
    return { ok: false, message: `the audit log holds ${lines.length} lines, not more than the ${keepTailLines} lines kept in the active file: there is nothing to migrate` };
  }
  const v = verifySegment(lines);
  if (!v.ok) {
    return { ok: false, message: `nothing was migrated, the log is untouched: ${v.message}. Restore the log from a backup, or move it away to start a new chain` };
  }
  const keep = keptCount(lines, keepTailLines, keepTailMaxBytes);
  const cut = lines.length - keep;
  const pieces: MigrationPiece[] = [];
  let start = 0;
  while (start < cut) {
    let end = start;
    let bytes = 0;
    while (end < cut && bytes + lineBytes(lines[end] as string) <= maxBytes) {
      bytes += lineBytes(lines[end] as string);
      end++;
    }
    if (end === start) {
      return { ok: false, message: `nothing was migrated: entry #${start + 1} alone is ${lineBytes(lines[start] as string)} bytes, above the piece limit of ${maxBytes} bytes. Raise the limit above the largest entry` };
    }
    const first = parseLine(lines[start]) as ParsedLine;
    const last = parseLine(lines[end - 1]) as ParsedLine;
    pieces.push({ name: archiveName(first.seq, last.seq, prefix), firstSeq: first.seq, lastSeq: last.seq, lastHash: last.hash, entries: end - start, bytes, lines: lines.slice(start, end) });
    start = end;
  }
  return { ok: true, pieces, kept: lines.slice(cut), entries: lines.length, segments: pieces.length };
}
