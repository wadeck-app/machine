import { describe, expect, it } from 'vitest';
import { GENESIS_HASH, appendAudit, verifyAuditChain } from './audit.js';
import {
  AUDIT_ARCHIVE_WARN_SEGMENTS,
  AUDIT_KEEP_TAIL_LINES,
  AUDIT_KEEP_TAIL_MAX_BYTES,
  AUDIT_SEGMENT_MAX_BYTES,
  archiveSidecarName,
  buildSealLine,
  parseArchiveName,
  archiveName,
  planMigration,
  planPrune,
  planRotation,
  retentionWarning,
  shouldRotate,
  verifyAuditSegments,
  verifyJunction,
  verifySegment,
  type SegmentInput,
} from './auditSegments.js';

function chain(n: number, from = 0, startPrev = GENESIS_HASH, pad = ''): { lines: string[]; last: string } {
  const lines: string[] = [];
  let prev = startPrev;
  for (let i = from; i < from + n; i++) {
    const r = appendAudit({ prevHash: prev, seq: i, entry: { event: 'accepted', n: i, command: `echo ${i}${pad}` } });
    lines.push(r.line);
    prev = r.hash;
  }
  return { lines, last: prev };
}

/** Split a chain of n entries at the given cut points into named segments (archives, then the active one). */
function split(n: number, cuts: number[]): SegmentInput[] {
  const all = chain(n).lines;
  const bounds = [0, ...cuts, n];
  const out: SegmentInput[] = [];
  for (let k = 0; k < bounds.length - 1; k++) {
    const a = bounds[k] as number;
    const b = bounds[k + 1] as number;
    const active = k === bounds.length - 2;
    out.push({ name: active ? 'audit.log' : archiveName(a, b - 1), lines: all.slice(a, b) });
  }
  return out;
}

describe('constants', () => {
  it('pins ROT-1, ROT-2 and ROT-4', () => {
    expect(AUDIT_SEGMENT_MAX_BYTES).toBe(4 * 1024 * 1024);
    expect(AUDIT_KEEP_TAIL_LINES).toBe(2000);
    expect(AUDIT_KEEP_TAIL_MAX_BYTES).toBe(1024 * 1024);
    expect(AUDIT_ARCHIVE_WARN_SEGMENTS).toBe(20);
  });
});

describe('segment names', () => {
  it('builds audit.<first>-<last>.log with 10 digit padding and its sidecar', () => {
    expect(archiveName(0, 10407)).toBe('audit.0000000000-0000010407.log');
    expect(archiveSidecarName(0, 10407)).toBe('audit.0000000000-0000010407.log.meta.json');
  });

  it('round trips and sorts lexicographically as numbers', () => {
    expect(parseArchiveName('audit.0000000000-0000010407.log')).toEqual({ ok: true, firstSeq: 0, lastSeq: 10407 });
    expect([archiveName(10408, 20000), archiveName(0, 10407)].sort()[0]).toBe(archiveName(0, 10407));
  });

  it('refuses a malformed name with the expected pattern', () => {
    for (const bad of ['audit.log', 'audit.1-2.log', 'audit.0000000000-0000000001.log.part', 'x.0000000000-0000000001.log']) {
      const r = parseArchiveName(bad);
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.message).toContain('audit.<firstSeq>-<lastSeq>.log');
      }
    }
  });

  it('refuses a range that is not ordered, naming the file', () => {
    const r = parseArchiveName('audit.0000000005-0000000002.log');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.message).toContain('audit.0000000005-0000000002.log');
    }
  });

  it('supports another prefix (wake log)', () => {
    expect(archiveName(1, 2, 'wake-audit')).toBe('wake-audit.0000000001-0000000002.log');
    expect(parseArchiveName('wake-audit.0000000001-0000000002.log', 'wake-audit')).toMatchObject({ ok: true, firstSeq: 1, lastSeq: 2 });
    expect(parseArchiveName('wake-audit.0000000001-0000000002.log').ok).toBe(false);
  });

  it('refuses invalid numbers when building', () => {
    expect(() => archiveName(-1, 3)).toThrow(/firstSeq/);
    expect(() => archiveName(5, 3)).toThrow(/lastSeq/);
    expect(() => archiveName(1.5, 3)).toThrow(/firstSeq/);
  });
});

describe('shouldRotate (ROT-1)', () => {
  it('rotates only above the limit, counting the incoming line', () => {
    expect(shouldRotate(AUDIT_SEGMENT_MAX_BYTES - 10, 10)).toBe(false);
    expect(shouldRotate(AUDIT_SEGMENT_MAX_BYTES - 10, 11)).toBe(true);
    expect(shouldRotate(0, 5)).toBe(false);
  });

  it('refuses negative or non integer sizes loudly', () => {
    expect(() => shouldRotate(-1, 1)).toThrow(/size/);
    expect(() => shouldRotate(1, Number.NaN)).toThrow(/incoming/);
  });
});

describe('planRotation (ROT-2 cut rule)', () => {
  it('keeps the newest 2000 lines and archives the rest at a line boundary', () => {
    const { lines } = chain(2500);
    const p = planRotation(lines);
    expect(p.ok).toBe(true);
    if (!p.ok) {
      return;
    }
    expect(p.kept).toHaveLength(2000);
    expect(p.archive).toHaveLength(500);
    expect([...p.archive, ...p.kept]).toEqual(lines);
    expect(p.archiveFirstSeq).toBe(0);
    expect(p.archiveLastSeq).toBe(499);
    expect(p.archiveName).toBe('audit.0000000000-0000000499.log');
    expect(p.archiveLastHash).toBe(JSON.parse(lines[499] as string).hash);
    expect(p.keptFirstSeq).toBe(500);
    expect(p.archiveBytes).toBe(p.archive.reduce((s, l) => s + Buffer.byteLength(l) + 1, 0));
    expect(p.archiveEntries).toBe(500);
  });

  it('continues from an active file that already starts above 0', () => {
    const first = chain(3000);
    const tail = first.lines.slice(500);
    const p = planRotation(tail);
    expect(p.ok).toBe(true);
    if (!p.ok) {
      return;
    }
    expect(p.archiveFirstSeq).toBe(500);
    expect(p.archiveLastSeq).toBe(999);
    expect(p.keptFirstSeq).toBe(1000);
  });

  it('bounds the kept tail to 1 MiB: fewer lines are kept when 2000 lines are larger', () => {
    // 2600 lines of about 1 KiB each: 2000 of them are about 2 MiB, above the bound
    const { lines } = chain(2600, 0, GENESIS_HASH, 'x'.repeat(900));
    const p = planRotation(lines);
    expect(p.ok).toBe(true);
    if (!p.ok) {
      return;
    }
    const keptBytes = p.kept.reduce((s, l) => s + Buffer.byteLength(l) + 1, 0);
    expect(keptBytes).toBeLessThanOrEqual(AUDIT_KEEP_TAIL_MAX_BYTES);
    expect(p.kept.length).toBeLessThan(2000);
    expect(p.kept.length).toBeGreaterThan(0);
    expect([...p.archive, ...p.kept]).toEqual(lines);
  });

  it('refuses to rotate when there is nothing older than the kept tail, with cause and fix', () => {
    const r = planRotation(chain(2000).lines);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.message).toMatch(/2000/);
      expect(r.message).toMatch(/lines/);
    }
  });

  it('refuses a damaged first or cut line naming the entry', () => {
    const { lines } = chain(2100);
    lines[0] = '{not json';
    const r = planRotation(lines);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.message).toMatch(/line 1/);
    }
  });

  it('honours an explicit tail size', () => {
    const p = planRotation(chain(10).lines, { keepTailLines: 3 });
    expect(p.ok && p.kept.length).toBe(3);
  });
});

describe('seal entries (ROT-5)', () => {
  it('audit-rotated continues seq and prev from the head, and the chain verifies', () => {
    const { lines, last } = chain(5);
    const seal = buildSealLine({ event: 'audit-rotated', archive: 'audit.0000000000-0000000002.log', firstSeq: 0, lastSeq: 2, lastHash: 'ab'.repeat(32), entries: 3, bytes: 900 }, { seq: 4, hash: last });
    const parsed = JSON.parse(seal.line);
    expect(parsed.seq).toBe(5);
    expect(parsed.prev).toBe(last);
    expect(parsed.entry.event).toBe('audit-rotated');
    expect(parsed.entry.archive).toBe('audit.0000000000-0000000002.log');
    expect(seal.hash).toBe(parsed.hash);
    expect(verifyAuditChain([...lines, seal.line])).toMatchObject({ ok: true, entries: 6, lastHash: seal.hash });
  });

  it('audit-pruned and audit-migrated carry their fields', () => {
    const head = { seq: 9, hash: 'cd'.repeat(32) };
    const pruned = JSON.parse(buildSealLine({ event: 'audit-pruned', firstSeq: 0, lastSeq: 99, lastHash: 'ef'.repeat(32), entries: 100, oldestTs: 't0', newestTs: 't1', via: 'cli' }, head).line);
    expect(pruned.entry).toMatchObject({ event: 'audit-pruned', firstSeq: 0, lastSeq: 99, entries: 100, oldestTs: 't0', newestTs: 't1', via: 'cli' });
    expect(pruned.seq).toBe(10);
    const migrated = JSON.parse(buildSealLine({ event: 'audit-migrated', segments: 3, entries: 30000, originalSha256: '12'.repeat(32) }, head).line);
    expect(migrated.entry).toMatchObject({ event: 'audit-migrated', segments: 3, entries: 30000 });
  });

  it('refuses a malformed head or field, naming it', () => {
    expect(() => buildSealLine({ event: 'audit-migrated', segments: 1, entries: 1, originalSha256: 'z' }, { seq: 1, hash: 'a'.repeat(64) })).toThrow(/originalSha256/);
    expect(() => buildSealLine({ event: 'audit-migrated', segments: 1, entries: 1, originalSha256: 'a'.repeat(64) }, { seq: -1, hash: 'a'.repeat(64) })).toThrow(/head/);
    expect(() => buildSealLine({ event: 'audit-migrated', segments: 1, entries: 1, originalSha256: 'a'.repeat(64) }, { seq: 1, hash: 'short' })).toThrow(/head/);
    expect(() => buildSealLine({ event: 'audit-rotated', archive: 'a', firstSeq: 3, lastSeq: 2, lastHash: 'a'.repeat(64), entries: 1, bytes: 1 }, { seq: 1, hash: 'a'.repeat(64) })).toThrow(/lastSeq/);
  });
});

describe('verifySegment (startSeq/startPrev)', () => {
  it('accepts a segment that starts at seq 5 with the right prev', () => {
    const all = chain(12);
    const prev5 = JSON.parse(all.lines[4] as string).hash as string;
    const r = verifySegment(all.lines.slice(5, 9), { startSeq: 5, startPrev: prev5 });
    expect(r).toMatchObject({ ok: true, entries: 4, firstSeq: 5, lastSeq: 8, firstPrev: prev5 });
    if (r.ok) {
      expect(r.lastHash).toBe(JSON.parse(all.lines[8] as string).hash);
    }
  });

  it('defaults to (0, GENESIS) like the existing verifier', () => {
    const { lines, last } = chain(4);
    expect(verifySegment(lines)).toMatchObject({ ok: true, entries: 4, lastHash: last, firstSeq: 0, lastSeq: 3 });
    expect(verifySegment([])).toMatchObject({ ok: true, entries: 0, lastHash: GENESIS_HASH });
  });

  it('rejects another startPrev, a wrong seq and an edited entry with "entry #" messages', () => {
    const all = chain(12);
    const prev5 = JSON.parse(all.lines[4] as string).hash as string;
    const seg = all.lines.slice(5, 9);
    const a = verifySegment(seg, { startSeq: 5, startPrev: 'f'.repeat(64) });
    expect(a).toMatchObject({ ok: false, entry: 6, index: 0 });
    const b = verifySegment(seg, { startSeq: 6, startPrev: prev5 });
    expect(b).toMatchObject({ ok: false, entry: 7 });
    const edited = [...seg];
    edited[2] = (edited[2] as string).replace('echo 7', 'echo EVIL');
    const c = verifySegment(edited, { startSeq: 5, startPrev: prev5 });
    expect(c).toMatchObject({ ok: false, entry: 8, index: 2 });
    if (!c.ok) {
      expect(c.message).toContain('entry #8');
      expect(c.message).toMatch(/modified/);
      expect(c.message).toMatch(/copy|keep/i);
    }
    for (const r of [a, b]) if (!r.ok) {
      expect(r.message).not.toMatch(/line \d/);
    }
  });

  it('flags invalid JSON, wrong shape, and deleted entries with a fix', () => {
    const { lines } = chain(5);
    const json = [...lines];
    json[1] = 'nope';
    const j = verifySegment(json);
    expect(j).toMatchObject({ ok: false, entry: 2 });
    const shape = [...lines];
    shape[3] = '{"seq":3}';
    expect(verifySegment(shape)).toMatchObject({ ok: false, entry: 4 });
    const del = [...lines];
    del.splice(2, 1);
    const d = verifySegment(del);
    expect(d).toMatchObject({ ok: false, entry: 3 });
    if (!d.ok) {
      expect(d.message).toMatch(/deleted|reordered|inserted/);
    }
  });

  it('refuses invalid options loudly', () => {
    expect(() => verifySegment([], { startSeq: -1, startPrev: GENESIS_HASH })).toThrow(/startSeq/);
    expect(() => verifySegment([], { startSeq: 0, startPrev: 'short' })).toThrow(/startPrev/);
  });

  it('agrees with verifyAuditChain on a whole chain', () => {
    const { lines } = chain(30);
    const a = verifyAuditChain(lines);
    const b = verifySegment(lines);
    expect(a.ok && b.ok && a.lastHash === b.lastHash && a.entries === b.entries).toBe(true);
  });
});

describe('split of a 30-line chain at every boundary', () => {
  it('both halves verify and the pair verifies as a set', () => {
    for (let cut = 1; cut < 30; cut++) {
      const segs = split(30, [cut]);
      const r = verifyAuditSegments(segs);
      expect(r.ok, `cut ${cut}`).toBe(true);
      expect(r.problems).toEqual([]);
      expect(r.warnings).toEqual([]);
      expect(r.totalEntries).toBe(30);
      expect(r.segments.map((s) => s.entries)).toEqual([cut, 30 - cut]);
    }
  });

  it('verifies junctions alone from segment summaries', () => {
    const segs = split(30, [10]);
    const a = verifySegment(segs[0]?.lines as string[]);
    const b = verifySegment(segs[1]?.lines as string[], { startSeq: 10, startPrev: a.ok ? a.lastHash : '' });
    expect(a.ok && b.ok).toBe(true);
    if (a.ok && b.ok) {
      expect(verifyJunction({ name: 'a', lastSeq: a.lastSeq, lastHash: a.lastHash }, { name: 'b', firstSeq: b.firstSeq, firstPrev: b.firstPrev })).toBeNull();
    }
  });
});

describe('verifyAuditSegments problems name segment, entry, cause and fix', () => {
  it('a gap between two segments (a segment was deleted)', () => {
    const segs = split(30, [10, 20]);
    const r = verifyAuditSegments([segs[0] as SegmentInput, segs[2] as SegmentInput]);
    expect(r.ok).toBe(false);
    const p = r.problems[0];
    expect(p).toMatchObject({ kind: 'gap', segment: 'audit.log' });
    expect(p?.message).toContain('audit.0000000000-0000000009.log');
    expect(p?.message).toContain('audit.log');
    expect(p?.message).toMatch(/missing|deleted/);
    expect(p?.message).toMatch(/restore/i);
  });

  it('an overlap', () => {
    const segs = split(30, [10, 20]);
    const dup: SegmentInput = { name: archiveName(5, 14), lines: chain(30).lines.slice(5, 15) };
    const r = verifyAuditSegments([segs[0] as SegmentInput, dup, segs[2] as SegmentInput]);
    expect(r.ok).toBe(false);
    expect(r.problems.some((p) => p.kind === 'overlap')).toBe(true);
  });

  it('swapped order is reported (not silently re-sorted)', () => {
    const segs = split(30, [10, 20]);
    const r = verifyAuditSegments([segs[1] as SegmentInput, segs[0] as SegmentInput, segs[2] as SegmentInput]);
    expect(r.ok).toBe(false);
    expect(r.problems.some((p) => p.kind === 'order' || p.kind === 'overlap')).toBe(true);
  });

  it('missing newest archive: the active segment points to nothing', () => {
    const segs = split(30, [10, 20]);
    const r = verifyAuditSegments([segs[0] as SegmentInput, segs[2] as SegmentInput]);
    expect(r.ok).toBe(false);
    expect(r.problems.some((p) => p.segment === 'audit.log')).toBe(true);
  });

  it('a cut tail of an archive is a gap or a name mismatch naming the archive', () => {
    const segs = split(30, [10, 20]);
    const cut: SegmentInput = { name: (segs[0] as SegmentInput).name, lines: (segs[0] as SegmentInput).lines.slice(0, 7) };
    const r = verifyAuditSegments([cut, segs[1] as SegmentInput, segs[2] as SegmentInput]);
    expect(r.ok).toBe(false);
    expect(r.problems.some((p) => p.segment === cut.name || p.message.includes(cut.name))).toBe(true);
  });

  it('an archive replaced by another with the same range: junction hash mismatch', () => {
    const segs = split(30, [10, 20]);
    const other = chain(10, 0, GENESIS_HASH, 'z').lines;
    const swapped: SegmentInput = { name: (segs[0] as SegmentInput).name, lines: other };
    const r = verifyAuditSegments([swapped, segs[1] as SegmentInput, segs[2] as SegmentInput]);
    expect(r.ok).toBe(false);
    const p = r.problems.find((q) => q.kind === 'junction');
    expect(p).toBeDefined();
    expect(p?.message).toContain(swapped.name);
  });

  it('an edited last line of an archive: names the segment and the entry', () => {
    const segs = split(30, [10, 20]);
    const lines = [...(segs[0] as SegmentInput).lines];
    lines[9] = (lines[9] as string).replace('echo 9', 'echo EVIL');
    const r = verifyAuditSegments([{ name: (segs[0] as SegmentInput).name, lines }, segs[1] as SegmentInput, segs[2] as SegmentInput]);
    expect(r.ok).toBe(false);
    expect(r.problems[0]).toMatchObject({ kind: 'entry', segment: (segs[0] as SegmentInput).name, entry: 10 });
    expect(r.problems[0]?.message).toContain('entry #10');
  });

  it('an edit inside an archive body stops at that entry and the other segments are still checked', () => {
    const segs = split(30, [10, 20]);
    const lines = [...(segs[1] as SegmentInput).lines];
    lines[3] = (lines[3] as string).replace('echo 13', 'echo EVIL');
    const r = verifyAuditSegments([segs[0] as SegmentInput, { name: (segs[1] as SegmentInput).name, lines }, segs[2] as SegmentInput]);
    expect(r.ok).toBe(false);
    expect(r.problems[0]).toMatchObject({ kind: 'entry', entry: 14 });
    expect(r.segments).toHaveLength(3);
    expect(r.segments[0]).toMatchObject({ ok: true });
    expect(r.segments[1]).toMatchObject({ ok: false });
  });

  it('a file name that disagrees with its content', () => {
    const segs = split(30, [10, 20]);
    const renamed: SegmentInput = { name: archiveName(0, 8), lines: (segs[0] as SegmentInput).lines };
    const r = verifyAuditSegments([renamed, segs[1] as SegmentInput, segs[2] as SegmentInput]);
    expect(r.ok).toBe(false);
    expect(r.problems.some((p) => p.kind === 'name' && p.segment === renamed.name)).toBe(true);
  });

  it('an empty list is clean; an unparseable archive name is a problem', () => {
    expect(verifyAuditSegments([]).ok).toBe(true);
    const r = verifyAuditSegments([{ name: 'audit.old', lines: chain(2).lines }, { name: 'audit.log', lines: chain(2, 2, JSON.parse(chain(2).lines[1] as string).hash).lines }]);
    expect(r.problems.some((p) => p.kind === 'name' && p.segment === 'audit.old')).toBe(true);
  });

  it('an empty archive is a problem naming it', () => {
    const r = verifyAuditSegments([{ name: archiveName(0, 3), lines: [] }, { name: 'audit.log', lines: chain(3, 4).lines }]);
    expect(r.ok).toBe(false);
    expect(r.problems.some((p) => p.segment === archiveName(0, 3))).toBe(true);
  });
});

describe('head missing and audit-pruned (ROT-6)', () => {
  function suffixFrom(start: number, total: number, extra: string[] = []): { segs: SegmentInput[]; prevHash: string; all: string[] } {
    const all = chain(total).lines;
    const prevHash = JSON.parse(all[start - 1] as string).hash as string;
    return { segs: [{ name: 'audit.log', lines: [...extra, ...all.slice(start)] }], prevHash, all };
  }

  it('a log that starts at seq 0 has no head warning', () => {
    expect(verifyAuditSegments(split(10, [5])).warnings).toEqual([]);
  });

  it('oldest retained segment starting above 0 without an audit-pruned entry is a warning, not a failure', () => {
    const { segs } = suffixFrom(5, 10);
    const r = verifyAuditSegments(segs);
    expect(r.ok).toBe(true);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]?.kind).toBe('head-missing');
    expect(r.warnings[0]?.message).toMatch(/entries 0\.\.4/);
    expect(r.warnings[0]?.message).toMatch(/audit-pruned/);
  });

  it('an audit-pruned entry whose lastHash equals the oldest firstPrev is clean', () => {
    const all = chain(10).lines;
    const lastHash = JSON.parse(all[4] as string).hash as string;
    // the pruned entry lives in a later line of the retained log
    const head = JSON.parse(all[9] as string);
    const seal = buildSealLine({ event: 'audit-pruned', firstSeq: 0, lastSeq: 4, lastHash, entries: 5, oldestTs: 'a', newestTs: 'b', via: 'cli' }, { seq: 9, hash: head.hash });
    const segs: SegmentInput[] = [{ name: 'audit.log', lines: [...all.slice(5), seal.line] }];
    const r = verifyAuditSegments(segs);
    expect(r.ok).toBe(true);
    expect(r.warnings).toEqual([]);
  });

  it('an audit-pruned entry with another lastHash or range does not cover the head', () => {
    const all = chain(10).lines;
    const head = JSON.parse(all[9] as string);
    const seal = buildSealLine({ event: 'audit-pruned', firstSeq: 0, lastSeq: 4, lastHash: 'a'.repeat(64), entries: 5, oldestTs: 'a', newestTs: 'b', via: 'cli' }, { seq: 9, hash: head.hash });
    const r = verifyAuditSegments([{ name: 'audit.log', lines: [...all.slice(5), seal.line] }]);
    expect(r.ok).toBe(true);
    expect(r.warnings[0]?.kind).toBe('head-missing');
  });

  it('a pruned entry must cover from entry 0 (a first prune) or follow an earlier one', () => {
    const all = chain(12).lines;
    const h4 = JSON.parse(all[4] as string).hash as string;
    const h7 = JSON.parse(all[7] as string).hash as string;
    const head = JSON.parse(all[11] as string);
    const s1 = buildSealLine({ event: 'audit-pruned', firstSeq: 0, lastSeq: 4, lastHash: h4, entries: 5, oldestTs: 'a', newestTs: 'b', via: 'cli' }, { seq: 11, hash: head.hash });
    const s2 = buildSealLine({ event: 'audit-pruned', firstSeq: 5, lastSeq: 7, lastHash: h7, entries: 3, oldestTs: 'a', newestTs: 'b', via: 'cli' }, { seq: 12, hash: s1.hash });
    const r = verifyAuditSegments([{ name: 'audit.log', lines: [...all.slice(8), s1.line, s2.line] }]);
    expect(r.ok).toBe(true);
    expect(r.warnings).toEqual([]);
    const gap = verifyAuditSegments([{ name: 'audit.log', lines: [...all.slice(8), s2.line] }]);
    // s2 does not chain here (its prev is s1): the chain is broken, which is a failure, not a warning
    expect(gap.ok).toBe(false);
  });
});

describe('head missing: seals of older prunes aged out (D-7-2, WP A1)', () => {
  const prunedSeal = (all: string[], firstSeq: number, lastSeq: number, headIndex: number, lastHash?: string) => {
    const head = JSON.parse(all[headIndex] as string);
    return buildSealLine(
      { event: 'audit-pruned', firstSeq, lastSeq, lastHash: lastHash ?? (JSON.parse(all[lastSeq] as string).hash as string), entries: lastSeq - firstSeq + 1, oldestTs: 'a', newestTs: 'b', via: 'daemon' },
      { seq: head.seq as number, hash: head.hash as string },
    );
  };

  it('one covering seal is enough when the seals of the older prunes are gone: no warning, an [info] says why', () => {
    // entries 0..11 were pruned in three steps; the seals of the two oldest steps lived in archives that were pruned too
    const all = chain(14).lines;
    const seal = prunedSeal(all, 8, 11, 13);
    const r = verifyAuditSegments([{ name: 'audit.log', lines: [...all.slice(12), seal.line] }]);
    expect(r.ok).toBe(true);
    expect(r.warnings).toEqual([]);
    expect(r.infos).toHaveLength(1);
    expect(r.infos[0]?.kind).toBe('older-prunes-aged-out');
    expect(r.infos[0]?.message).toMatch(/entries 0\.\.7/);
  });

  it('a seal that covers the head from entry 0 gives no info', () => {
    const all = chain(10).lines;
    const seal = prunedSeal(all, 0, 4, 9);
    const r = verifyAuditSegments([{ name: 'audit.log', lines: [...all.slice(5), seal.line] }]);
    expect(r.warnings).toEqual([]);
    expect(r.infos).toEqual([]);
  });

  it('a seal with an earlier firstSeq that is itself covered by a retained seal gives no info', () => {
    const all = chain(14).lines;
    const s1 = prunedSeal(all, 0, 7, 13);
    const s2 = buildSealLine({ event: 'audit-pruned', firstSeq: 8, lastSeq: 11, lastHash: JSON.parse(all[11] as string).hash as string, entries: 4, oldestTs: 'a', newestTs: 'b', via: 'daemon' }, { seq: 14, hash: s1.hash });
    const r = verifyAuditSegments([{ name: 'audit.log', lines: [...all.slice(12), s1.line, s2.line] }]);
    expect(r.warnings).toEqual([]);
    expect(r.infos).toEqual([]);
  });

  it('no covering seal at all is still the warning', () => {
    const all = chain(14).lines;
    const other = prunedSeal(all, 2, 7, 13);
    const r = verifyAuditSegments([{ name: 'audit.log', lines: [...all.slice(12), other.line] }]);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]?.kind).toBe('head-missing');
    expect(r.infos).toEqual([]);
  });

  it('a seal for the right range with a wrong lastHash is still the warning', () => {
    const all = chain(14).lines;
    const seal = prunedSeal(all, 8, 11, 13, 'a'.repeat(64));
    const r = verifyAuditSegments([{ name: 'audit.log', lines: [...all.slice(12), seal.line] }]);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]?.kind).toBe('head-missing');
  });
});

describe('verifyAuditSegments reports sealed-entry mismatch (audit-rotated vs files)', () => {
  it('an audit-rotated entry that disagrees with the archive it names is a problem', () => {
    const all = chain(12).lines;
    const a = all.slice(0, 8);
    const rest = all.slice(8);
    // seal claims another lastHash for the archive
    const head = JSON.parse(rest[rest.length - 1] as string);
    const seal = buildSealLine({ event: 'audit-rotated', archive: archiveName(0, 7), firstSeq: 0, lastSeq: 7, lastHash: 'a'.repeat(64), entries: 8, bytes: 1 }, { seq: head.seq, hash: head.hash });
    const r = verifyAuditSegments([{ name: archiveName(0, 7), lines: a }, { name: 'audit.log', lines: [...rest, seal.line] }]);
    expect(r.ok).toBe(false);
    expect(r.problems.some((p) => p.kind === 'seal' && p.message.includes(archiveName(0, 7)))).toBe(true);
  });

  it('a matching audit-rotated entry is clean', () => {
    const all = chain(12).lines;
    const a = all.slice(0, 8);
    const rest = all.slice(8);
    const head = JSON.parse(rest[rest.length - 1] as string);
    const lastHash = JSON.parse(a[7] as string).hash as string;
    const seal = buildSealLine({ event: 'audit-rotated', archive: archiveName(0, 7), firstSeq: 0, lastSeq: 7, lastHash, entries: 8, bytes: 1 }, { seq: head.seq, hash: head.hash });
    const r = verifyAuditSegments([{ name: archiveName(0, 7), lines: a }, { name: 'audit.log', lines: [...rest, seal.line] }]);
    expect(r.ok).toBe(true);
  });

  it('an audit-rotated entry naming an archive that is gone from the list is a problem when it is still retained history', () => {
    const all = chain(12).lines;
    const head = JSON.parse(all[11] as string);
    const lastHash = JSON.parse(all[7] as string).hash as string;
    const seal = buildSealLine({ event: 'audit-rotated', archive: archiveName(0, 7), firstSeq: 0, lastSeq: 7, lastHash, entries: 8, bytes: 1 }, { seq: head.seq, hash: head.hash });
    const r = verifyAuditSegments([{ name: 'audit.log', lines: [...all.slice(8), seal.line] }]);
    // entries 0..7 absent and no audit-pruned: head-missing warning, and the seal's archive is not an error here
    expect(r.ok).toBe(true);
    expect(r.warnings.some((w) => w.kind === 'head-missing')).toBe(true);
  });
});

describe('retentionWarning (ROT-4, ROT-6)', () => {
  it('is silent up to 20 archives and names the fix above', () => {
    expect(retentionWarning(0, 0)).toBeNull();
    expect(retentionWarning(20, 80 * 1024 * 1024)).toBeNull();
    const w = retentionWarning(21, 84 * 1024 * 1024);
    expect(w).toContain('21 segments');
    expect(w).toContain('84 MiB');
    expect(w).toContain('above 20');
    expect(w).toContain('machine audit prune --keep 20');
  });

  it('refuses invalid input loudly', () => {
    expect(() => retentionWarning(-1, 0)).toThrow(/archive/);
    expect(() => retentionWarning(1, -5)).toThrow(/bytes/);
  });
});

describe('planPrune (--keep n, entry before delete)', () => {
  const seg = (a: number, b: number, hashChar: string) => ({
    name: archiveName(a, b),
    firstSeq: a,
    lastSeq: b,
    lastHash: hashChar.repeat(64),
    entries: b - a + 1,
    bytes: 1000,
    oldestTs: `t${a}`,
    newestTs: `t${b}`,
  });
  const archives = [seg(0, 99, 'a'), seg(100, 199, 'b'), seg(200, 299, 'c'), seg(300, 399, 'd')];

  it('deletes the oldest, keeps the newest n, and describes ONE entry covering the deleted range', () => {
    const p = planPrune(archives, 2, 'cli');
    expect(p.ok).toBe(true);
    if (!p.ok) {
      return;
    }
    expect(p.delete.map((s) => s.name)).toEqual([archiveName(0, 99), archiveName(100, 199)]);
    expect(p.keep.map((s) => s.name)).toEqual([archiveName(200, 299), archiveName(300, 399)]);
    expect(p.seal).toEqual({ event: 'audit-pruned', firstSeq: 0, lastSeq: 199, lastHash: 'b'.repeat(64), entries: 200, oldestTs: 't0', newestTs: 't199', via: 'cli' });
    expect(p.steps).toEqual(['write-audit-pruned-entry', 'delete-archives-and-sidecars']);
    expect(p.deleteBytes).toBe(2000);
    expect(p.files).toEqual([archiveName(0, 99), archiveSidecarName(0, 99), archiveName(100, 199), archiveSidecarName(100, 199)]);
  });

  it('sorts input by firstSeq, never by the order given', () => {
    const p = planPrune([...archives].reverse(), 3, 'cli');
    expect(p.ok && p.delete.map((s) => s.name)).toEqual([archiveName(0, 99)]);
  });

  it('nothing to do when keep >= count, said without error', () => {
    const p = planPrune(archives, 4, 'cli');
    expect(p).toMatchObject({ ok: true, delete: [] });
    if (p.ok) {
      expect(p.seal).toBeNull();
    }
  });

  it('refuses keep < 1, non integer, with the fix', () => {
    for (const k of [0, -1, 1.5, Number.NaN]) {
      const p = planPrune(archives, k, 'cli');
      expect(p.ok).toBe(false);
      if (!p.ok) {
        expect(p.message).toMatch(/--keep/);
      }
    }
  });

  it('refuses a deleted range that is not contiguous (a missing archive) naming both files', () => {
    const p = planPrune([seg(0, 99, 'a'), seg(200, 299, 'c'), seg(300, 399, 'd')], 1, 'cli');
    expect(p.ok).toBe(false);
    if (!p.ok) {
      expect(p.message).toContain(archiveName(0, 99));
      expect(p.message).toContain(archiveName(200, 299));
      expect(p.message).toMatch(/machine audit verify/);
    }
  });
});

describe('planMigration (ROT-13 cut)', () => {
  it('splits into pieces of at most maxBytes at line boundaries, keeping the last 2000 lines active', () => {
    const { lines } = chain(5000);
    const lineBytes = Buffer.byteLength(lines[0] as string) + 1;
    const p = planMigration(lines, { maxBytes: lineBytes * 1000 + 50 });
    expect(p.ok).toBe(true);
    if (!p.ok) {
      return;
    }
    expect(p.kept).toHaveLength(2000);
    expect(p.pieces.length).toBeGreaterThanOrEqual(3);
    for (const piece of p.pieces) expect(piece.bytes).toBeLessThanOrEqual(lineBytes * 1000 + 50);
    expect([...p.pieces.flatMap((x) => x.lines), ...p.kept]).toEqual(lines);
    expect(p.pieces[0]?.name).toBe(archiveName(0, (p.pieces[0]?.lastSeq as number)));
    for (let i = 1; i < p.pieces.length; i++) expect(p.pieces[i]?.firstSeq).toBe((p.pieces[i - 1]?.lastSeq as number) + 1);
    expect(p.entries).toBe(5000);
    expect(p.segments).toBe(p.pieces.length);
  });

  it('refuses a single line larger than the piece size, naming the entry', () => {
    const r = planMigration(chain(2100).lines, { maxBytes: 10 });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.message).toMatch(/entry #1/);
    }
  });

  it('refuses a broken chain without producing a plan', () => {
    const { lines } = chain(2100);
    lines[50] = lines[50]?.replace('echo 50', 'echo EVIL') as string;
    const r = planMigration(lines);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.message).toContain('entry #51');
    }
  });

  it('nothing to migrate when the log is not larger than the kept tail', () => {
    const r = planMigration(chain(1500).lines);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.message).toMatch(/2000/);
    }
  });
});

describe('coupling with the idle-suspend script (ROT-2)', () => {
  it('the lines kept in the active audit file are the lines the idle script reads (tail -n)', async () => {
    const { IDLE_AUDIT_TAIL_LINES } = await import('./idleSuspend.js');
    expect(AUDIT_KEEP_TAIL_LINES).toBe(IDLE_AUDIT_TAIL_LINES);
  });
});
