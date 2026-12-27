import { describe, expect, it } from 'vitest';
import { AUDIT_RETENTION_DAYS, AUDIT_USUAL_SWEEP_ARCHIVES, AUDIT_USUAL_SWEEP_SPAN_DAYS, planAgePrune, type PruneCandidate } from './auditSegments.js';

// WP A4 (D-7-2..D-7-5, D-7-11, D-7-15, D-7-16): the pure plan of the age based prune. No clock, no file system.

const DAY = 86_400_000;
const NOW = Date.UTC(2027, 0, 1, 12, 0, 0);
const iso = (ms: number): string => new Date(ms).toISOString();
const DIR = 'C:/cfg/audit-archive';

/** `n` contiguous archives of 10 entries; archive i ends `endsDaysAgo[i]` days before NOW and starts 1 day before its end. */
function archives(endsDaysAgo: number[]): PruneCandidate[] {
  return endsDaysAgo.map((d, i) => ({
    name: `audit.${String(i * 10).padStart(10, '0')}-${String(i * 10 + 9).padStart(10, '0')}.log`,
    firstSeq: i * 10,
    lastSeq: i * 10 + 9,
    lastHash: String(i).repeat(64).slice(0, 64),
    entries: 10,
    bytes: 1000,
    oldestTs: iso(NOW - (d + 1) * DAY),
    newestTs: iso(NOW - d * DAY),
  }));
}
const plan = (c: PruneCandidate[], over: { nowMs?: number; newestEntryMs?: number; days?: number } = {}) =>
  planAgePrune(c, { nowMs: over.nowMs ?? NOW, newestEntryMs: over.newestEntryMs ?? NOW - 1000, days: over.days ?? 90, archiveDir: DIR, via: 'daemon' });

describe('constants', () => {
  it('pin the retention and the usual size of a sweep', () => {
    expect(AUDIT_RETENTION_DAYS).toBe(90);
    expect(AUDIT_USUAL_SWEEP_ARCHIVES).toBe(2);
    expect(AUDIT_USUAL_SWEEP_SPAN_DAYS).toBe(7);
  });
});

describe('planAgePrune', () => {
  it('deletes the oldest archives whose last entry is older than the days, keeps the others, one seal for the range', () => {
    const p = plan(archives([100, 95, 50, 10, 1]));
    if (!p.ok) {
      throw new Error(p.message);
    }
    expect(p.delete.map((a) => a.firstSeq)).toEqual([0, 10]);
    expect(p.keep.map((a) => a.firstSeq)).toEqual([20, 30, 40]);
    expect(p.files).toEqual([p.delete[0]?.name, `${p.delete[0]?.name}.meta.json`, p.delete[1]?.name, `${p.delete[1]?.name}.meta.json`]);
    expect(p.seal).toMatchObject({ event: 'audit-pruned', firstSeq: 0, lastSeq: 19, entries: 20, via: 'daemon', oldestTs: iso(NOW - 101 * DAY), newestTs: iso(NOW - 95 * DAY) });
    expect(p.warnings).toEqual([]);
  });

  it('boundary: exactly 90 days is kept, 90 days and 1 ms is deleted', () => {
    const exactly = archives([90, 1]);
    const p1 = plan(exactly);
    if (!p1.ok) {
      throw new Error(p1.message);
    }
    expect(p1.delete).toEqual([]);
    expect(p1.seal).toBeNull();
    const over = archives([90, 1]);
    (over[0] as PruneCandidate).newestTs = iso(NOW - 90 * DAY - 1);
    const p2 = plan(over);
    if (!p2.ok) {
      throw new Error(p2.message);
    }
    expect(p2.delete).toHaveLength(1);
  });

  it('one archive only: never deleted, it is the newest', () => {
    const p = plan(archives([400]));
    if (!p.ok) {
      throw new Error(p.message);
    }
    expect(p.delete).toEqual([]);
    expect(p.keep).toHaveLength(1);
  });

  it('two archives both old: the newest stays (opening the log needs it)', () => {
    const p = plan(archives([400, 300]));
    if (!p.ok) {
      throw new Error(p.message);
    }
    expect(p.delete.map((a) => a.firstSeq)).toEqual([0]);
    expect(p.keep.map((a) => a.firstSeq)).toEqual([10]);
  });

  it('the input order does not matter (by firstSeq, never by date or name)', () => {
    const p = plan(archives([100, 95, 1]).reverse());
    if (!p.ok) {
      throw new Error(p.message);
    }
    expect(p.delete.map((a) => a.firstSeq)).toEqual([0, 10]);
  });

  it('stops at the first archive that is not old enough: an old archive after a young one is kept (a prefix keeps the chain verifiable)', () => {
    const p = plan(archives([100, 5, 100, 1]));
    if (!p.ok) {
      throw new Error(p.message);
    }
    expect(p.delete.map((a) => a.firstSeq)).toEqual([0]);
  });

  it('a gap inside the old run deletes NOTHING and warns with the path, the check command and what is kept', () => {
    const c = archives([200, 150, 120, 1]);
    (c[1] as PruneCandidate).firstSeq = 15;
    (c[1] as PruneCandidate).lastSeq = 24;
    (c[2] as PruneCandidate).firstSeq = 25;
    (c[2] as PruneCandidate).lastSeq = 34;
    const p = plan(c);
    if (!p.ok) {
      throw new Error(p.message);
    }
    expect(p.delete).toEqual([]);
    expect(p.seal).toBeNull();
    expect(p.warnings).toHaveLength(1);
    expect(p.warnings[0]).toContain(DIR);
    expect(p.warnings[0]).toContain('machine audit verify');
    expect(p.warnings[0]).toMatch(/nothing was deleted/);
  });

  it('an archive whose last entry has no readable ts is not deleted, ends the run and warns with its path', () => {
    const c = archives([200, 150, 120, 1]);
    (c[1] as PruneCandidate).newestTs = 'not a date';
    const p = plan(c);
    if (!p.ok) {
      throw new Error(p.message);
    }
    expect(p.delete.map((a) => a.firstSeq)).toEqual([0]);
    expect(p.warnings).toHaveLength(1);
    expect(p.warnings[0]).toContain(`${DIR}/${c[1]?.name}`);
    expect(p.warnings[0]).toMatch(/kept/);
  });

  it('clock guard: now earlier than the newest entry of the log deletes nothing and warns (clock set back)', () => {
    const p = plan(archives([400, 300, 1]), { nowMs: NOW - 10_000, newestEntryMs: NOW });
    if (!p.ok) {
      throw new Error(p.message);
    }
    expect(p.delete).toEqual([]);
    expect(p.seal).toBeNull();
    expect(p.warnings[0]).toMatch(/clock/);
    expect(p.warnings[0]).toMatch(/nothing was deleted/);
  });

  it('clock guard: now equal to the newest entry is allowed, 1 ms before is not', () => {
    const c = archives([400, 300, 1]);
    const ok = plan(c, { nowMs: NOW, newestEntryMs: NOW });
    if (!ok.ok) {
      throw new Error(ok.message);
    }
    expect(ok.delete.length).toBeGreaterThan(0);
    const bad = plan(c, { nowMs: NOW - 1, newestEntryMs: NOW });
    if (!bad.ok) {
      throw new Error(bad.message);
    }
    expect(bad.delete).toEqual([]);
  });

  it('a candidate newer than now also stops the sweep', () => {
    const c = archives([400, 300, 1]);
    (c[2] as PruneCandidate).newestTs = iso(NOW + DAY);
    const p = plan(c, { newestEntryMs: NOW - 1 });
    if (!p.ok) {
      throw new Error(p.message);
    }
    expect(p.delete).toEqual([]);
    expect(p.warnings[0]).toMatch(/clock/);
  });

  it('unusual sweep: more than the usual archives, or more than the usual span, is flagged with a warning that names what was removed and the fix', () => {
    const many = plan(archives([400, 390, 380, 370, 1]));
    if (!many.ok) {
      throw new Error(many.message);
    }
    expect(many.delete).toHaveLength(4);
    expect(many.unusual).not.toBeNull();
    expect(many.unusual).toMatch(/4 archives/);
    expect(many.unusual).toMatch(/clock/);
    expect(many.unusual).toContain('machine log --all');

    const usual = plan(archives([100, 95, 1]));
    if (!usual.ok) {
      throw new Error(usual.message);
    }
    expect(usual.unusual).toBeNull();

    // 2 archives (usual count) but a long span of history
    const c = archives([300, 100, 1]);
    const span = plan(c);
    if (!span.ok) {
      throw new Error(span.message);
    }
    expect(span.delete).toHaveLength(2);
    expect(span.unusual).not.toBeNull();
  });

  it('nothing to delete: no seal, no files, no unusual', () => {
    const p = plan(archives([10, 5, 1]));
    if (!p.ok) {
      throw new Error(p.message);
    }
    expect(p).toMatchObject({ delete: [], files: [], seal: null, unusual: null, warnings: [] });
  });

  it('invalid days or clock values are refused with a message', () => {
    expect(plan(archives([200, 1]), { days: 0 }).ok).toBe(false);
    expect(plan(archives([200, 1]), { nowMs: Number.NaN }).ok).toBe(false);
  });
});
