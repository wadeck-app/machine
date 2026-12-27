import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DAY_MS as DAY, JOURNAL_END as T_END, JOURNAL_OPTIONS, JOURNAL_SOURCE as SRC, makeJournalTemplates, type JournalTemplates, type JournalVariant } from './auditJournalFixture.js';
import { auditLayout, listArchives, pruneCandidates, verifyAuditFiles } from './auditStore.js';
import { FileAuditLog } from './stores.js';

// WP A5 (MACH-225): FileAuditLog.pruneOlderThan. The seal is chained FIRST, then the archives past the retention are deleted. A generated 120-day
// journal in a temp dir; the clock is always a parameter.

let templates: JournalTemplates;
beforeAll(() => {
  templates = makeJournalTemplates();
});
afterAll(() => templates.dispose());

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-audit-sweep-'));
  file = join(dir, 'audit.log');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const open = (): FileAuditLog => new FileAuditLog(file, JOURNAL_OPTIONS);
/** The generated journal copied in the temp dir and opened. */
function journal(variant: JournalVariant = 'short'): FileAuditLog {
  templates.copy(dir, variant);
  return open();
}

const archives = () => listArchives(auditLayout(file)).archives;
const newestTsOf = (index: number): number => Date.parse(pruneCandidates(auditLayout(file))[index]?.newestTs as string);
/** The clock at which exactly the first `count` archives are older than 90 days. */
const nowAging = (count: number): number => newestTsOf(count - 1) + 90 * DAY + 1;
const sealsOf = (): Record<string, unknown>[] => readFileSync(file, 'utf8').split('\n').filter((l) => l.includes('"audit-pruned"')).map((l) => (JSON.parse(l) as { entry: Record<string, unknown> }).entry);
const sidecarOf = (name: string): string => join(auditLayout(file).archiveDir, `${name}.meta.json`);

describe('pruneOlderThan: the seal first, then the archives past 90 days', { timeout: 120_000 }, () => {
  it('seals audit-pruned (via daemon) for the oldest archives past the retention, deletes them and their sidecars, keeps the rest, and the chain still verifies', () => {
    const log = journal();
    const before = archives();
    expect(before.length).toBeGreaterThan(10);
    const r = log.pruneOlderThan({ nowMs: nowAging(2) });
    expect(r.deleted).toBe(2);
    expect(r.sealWritten).toBe(true);
    expect(r.refused).toBeUndefined();
    expect(archives().map((a) => a.name)).toEqual(before.slice(2).map((a) => a.name));
    for (const gone of before.slice(0, 2)) {
      expect(existsSync(gone.path)).toBe(false);
      expect(existsSync(sidecarOf(gone.name))).toBe(false);
    }
    const seals = sealsOf();
    expect(seals).toHaveLength(1);
    expect(seals[0]).toMatchObject({ event: 'audit-pruned', via: 'daemon', firstSeq: before[0]?.firstSeq, lastSeq: before[1]?.lastSeq });
    const verified = verifyAuditFiles(file);
    expect(verified.ok, JSON.stringify(verified.problems)).toBe(true);
  });

  it('the head is unchanged for the next write, and a reopened log accepts and verifies', () => {
    const log = journal();
    log.pruneOlderThan({ nowMs: nowAging(1) });
    log.write({ ts: new Date(T_END + 1000).toISOString(), event: 'refused', source: SRC, reason: 'not-listed', id: 'after', shell: 'sh', command: 'x' });
    const again = open();
    again.write({ ts: new Date(T_END + 2000).toISOString(), event: 'refused', source: SRC, reason: 'not-listed', id: 'after2', shell: 'sh', command: 'y' });
    expect(verifyAuditFiles(file).ok).toBe(true);
  });

  it('exactly 90 days is kept (strictly older is deleted)', () => {
    const log = journal();
    const r = log.pruneOlderThan({ nowMs: newestTsOf(0) + 90 * DAY });
    expect(r.deleted).toBe(0);
    expect(sealsOf()).toHaveLength(0);
  });

  it('never deletes the newest archive nor the active file, whatever the age (clock far ahead, confirmed)', () => {
    const log = journal();
    const newest = archives()[archives().length - 1];
    const count = archives().length;
    const r = log.pruneOlderThan({ nowMs: T_END + 1000 * DAY, allowUnusual: true });
    expect(r.deleted).toBe(count - 1);
    expect(archives()).toHaveLength(1);
    expect(archives()[0]?.name).toBe(newest?.name);
    expect(existsSync(file)).toBe(true);
    expect(verifyAuditFiles(file).ok).toBe(true);
    // The log still opens (opening needs the newest archive).
    expect(() => open()).not.toThrow();
  });

  it('a clock earlier than the newest entry deletes nothing, seals nothing and says the clock', () => {
    const log = journal();
    const before = archives().map((a) => a.name);
    const r = log.pruneOlderThan({ nowMs: T_END - 1 });
    expect(r.deleted).toBe(0);
    expect(r.sealWritten).toBe(false);
    expect(r.warnings.join('\n')).toMatch(/clock/);
    expect(archives().map((a) => a.name)).toEqual(before);
    expect(sealsOf()).toHaveLength(0);
  });

  it('an unusual plan (more than 2 archives) is REFUSED: nothing sealed, nothing deleted, the message names the folder, what is kept and how to apply it', () => {
    const log = journal('long');
    const before = readFileSync(file, 'utf8');
    const names = archives().map((a) => a.name);
    const r = log.pruneOlderThan({ nowMs: T_END });
    expect(r.refused).toMatch(/more than usual/);
    expect(r.refused).toContain(auditLayout(file).archiveDir);
    expect(r.refused).toMatch(/machine stop/);
    expect(r.refused).toMatch(/kept/i);
    expect(r.deleted).toBe(0);
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(archives().map((a) => a.name)).toEqual(names);
  });

  it('the same unusual plan is applied once confirmed (allowUnusual), with the alarm text in the result', () => {
    const log = journal('long');
    const r = log.pruneOlderThan({ nowMs: T_END, allowUnusual: true });
    expect(r.refused).toBeUndefined();
    expect(r.deleted).toBeGreaterThan(2);
    expect(r.unusual).toMatch(/more than usual/);
    expect(verifyAuditFiles(file).ok).toBe(true);
  });

  it('a daily sweep over the last 30 days is usual each day, and the chain verifies at the end', () => {
    const log = journal('long');
    const first = T_END;
    let total = 0;
    for (let day = 0; day < 30; day++) {
      const r = log.pruneOlderThan({ nowMs: first + day * DAY, allowUnusual: day === 0 });
      expect(r.refused, `day ${day}`).toBeUndefined();
      total += r.deleted;
    }
    expect(total).toBeGreaterThan(5);
    const verified = verifyAuditFiles(file);
    expect(verified.ok, JSON.stringify(verified.problems)).toBe(true);
    expect(verified.warnings.join('\n')).not.toMatch(/deleted by hand/);
  });

  it('an archive whose last entry has no readable time is kept with a warning naming its path', () => {
    const log = journal('noTs');
    const r = log.pruneOlderThan({ nowMs: T_END + 1000 * DAY, allowUnusual: true });
    expect(r.deleted).toBe(0);
    expect(r.warnings.join('\n')).toContain(auditLayout(file).archiveDir);
    expect(sealsOf()).toHaveLength(0);
  });
});

describe('pruneOlderThan: crash safety and failed deletes', { timeout: 120_000 }, () => {
  it('a crash after the seal and before the first delete: the next sweep finishes the deletion WITHOUT a second seal, and the chain verifies in between', () => {
    const log = journal();
    const before = archives();
    const now = nowAging(2);
    expect(() =>
      log.pruneOlderThan({
        nowMs: now,
        afterSeal: () => {
          throw new Error('crash');
        },
      }),
    ).toThrow('crash');
    expect(sealsOf()).toHaveLength(1);
    expect(archives()).toHaveLength(before.length);
    // The seal is there and the files too: still verifiable.
    expect(verifyAuditFiles(file).ok).toBe(true);
    const reopened = open();
    const r = reopened.pruneOlderThan({ nowMs: now });
    expect(r.sealWritten).toBe(false);
    expect(r.deleted).toBe(2);
    expect(sealsOf()).toHaveLength(1);
    expect(archives().map((a) => a.name)).toEqual(before.slice(2).map((a) => a.name));
    expect(verifyAuditFiles(file).ok).toBe(true);
  });

  it('finishing a sealed deletion needs neither the clock guard nor the age (the decision is already recorded)', () => {
    const log = journal();
    const before = archives();
    expect(() =>
      log.pruneOlderThan({
        nowMs: nowAging(1),
        afterSeal: () => {
          throw new Error('crash');
        },
      }),
    ).toThrow('crash');
    const r = open().pruneOlderThan({ nowMs: T_END });
    expect(r.deleted).toBe(1);
    expect(r.sealWritten).toBe(false);
    expect(archives().map((a) => a.name)).toEqual(before.slice(1).map((a) => a.name));
  });

  it('a delete that fails (file in use on Windows: EBUSY): the seal is there, the file stays, the result names the path, the cause and the retry; the next sweep finishes without a second seal', () => {
    const log = journal();
    const before = archives();
    const busy = before[1]?.path as string;
    const now = nowAging(2);
    const r = log.pruneOlderThan({
      nowMs: now,
      unlink: (path) => {
        if (path === busy) {
          throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
        }
        unlinkSync(path);
      },
    });
    expect(r.sealWritten).toBe(true);
    expect(r.deleted).toBe(1);
    expect(r.failed).toHaveLength(1);
    expect(r.failed[0]).toContain(busy);
    expect(r.failed[0]).toContain('EBUSY');
    expect(r.warnings.join('\n')).toContain(busy);
    expect(existsSync(busy)).toBe(true);
    // The sidecar of the busy archive is kept with it.
    expect(existsSync(sidecarOf(before[1]?.name as string))).toBe(true);
    expect(sealsOf()).toHaveLength(1);
    expect(verifyAuditFiles(file).ok).toBe(true);
    const retry = log.pruneOlderThan({ nowMs: now });
    expect(retry.sealWritten).toBe(false);
    expect(retry.deleted).toBe(1);
    expect(retry.failed).toEqual([]);
    expect(existsSync(busy)).toBe(false);
    expect(sealsOf()).toHaveLength(1);
  });

  it('a sidecar that cannot be deleted does not stop the others and is retried (an orphan sidecar is removed by the next sweep)', () => {
    const log = journal();
    const before = archives();
    const side = sidecarOf(before[0]?.name as string);
    const now = nowAging(1);
    const r = log.pruneOlderThan({
      nowMs: now,
      unlink: (path) => {
        if (path === side) {
          throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
        }
        unlinkSync(path);
      },
    });
    expect(r.failed).toHaveLength(1);
    expect(existsSync(before[0]?.path as string)).toBe(false);
    expect(existsSync(side)).toBe(true);
    const retry = log.pruneOlderThan({ nowMs: now });
    expect(retry.failed).toEqual([]);
    expect(existsSync(side)).toBe(false);
    expect(sealsOf()).toHaveLength(1);
  });

  it('an orphan sidecar (its archive is gone) is removed even when nothing else is due', () => {
    const log = journal();
    const orphan = sidecarOf('audit.0000000000-0000000001.log');
    mkdirSync(auditLayout(file).archiveDir, { recursive: true });
    writeFileSync(orphan, '{"v":1}');
    const r = log.pruneOlderThan({ nowMs: T_END - 1000 * DAY });
    expect(existsSync(orphan)).toBe(false);
    expect(r.deleted).toBe(0);
  });

  it('refuses when the usage stats are behind: an archive above statsThroughSeq is never deleted, and the warning says why', () => {
    const log = journal();
    const first = archives()[0];
    const r = log.pruneOlderThan({ nowMs: nowAging(1), statsThroughSeq: (first?.lastSeq as number) - 1 });
    expect(r.deleted).toBe(0);
    expect(r.sealWritten).toBe(false);
    expect(r.warnings.join('\n')).toMatch(/last-use\.json/);
    expect(sealsOf()).toHaveLength(0);
    const ok = log.pruneOlderThan({ nowMs: nowAging(1), statsThroughSeq: first?.lastSeq as number });
    expect(ok.deleted).toBe(1);
  });
});
