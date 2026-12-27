import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DAY_MS as DAY, JOURNAL_END as T_END, JOURNAL_OPTIONS, JOURNAL_SOURCE as SRC, makeJournalTemplates, type JournalTemplates, type JournalVariant } from './auditJournalFixture.js';
import { auditLayout, listArchives, verifyAuditFiles } from './auditStore.js';
import { FileAuditLog, type RetentionOptions } from './stores.js';

// WP A6 (MACH-226): the triggers of the sweep of the daemon: at start (Q-S2), after a rotation, at most once per 24 h from `write` (D-7-6), no timer.
// Failures never reach `write`. The clock is injected.

let templates: JournalTemplates;
beforeAll(() => {
  templates = makeJournalTemplates();
});
afterAll(() => templates.dispose());

let dir: string;
let file: string;
let clock: number;
let notices: string[];
let warns: string[];
let sweeps: number[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-audit-retention-'));
  file = join(dir, 'audit.log');
  clock = T_END;
  notices = [];
  warns = [];
  sweeps = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function open(variant: JournalVariant | undefined, retention: Partial<RetentionOptions> = {}): FileAuditLog {
  if (variant !== undefined) {
    templates.copy(dir, variant);
  }
  return new FileAuditLog(file, {
    ...JOURNAL_OPTIONS,
    onNotice: (t) => notices.push(t),
    now: () => new Date(clock),
    retention: { warn: (t) => warns.push(t), afterSweep: (n) => sweeps.push(n), ...retention },
  });
}
const entry = (n: number): Record<string, string> => ({ ts: new Date(clock).toISOString(), event: 'refused', source: SRC, reason: 'not-listed', id: `n${n}`, shell: 'sh', command: `echo ${n}` });
const archiveCount = (): number => listArchives(auditLayout(file)).archives.length;
const sealCount = (): number => readFileSync(file, 'utf8').split('\n').filter((l) => l.includes('"event":"audit-pruned"')).length;

describe('the triggers of the daemon sweep', { timeout: 120_000 }, () => {
  it('start: applies even an unusual plan (Q-S2, whatever the stop duration), says so in the log, and warns with the alarm text', () => {
    const log = open('long');
    const before = archiveCount();
    const r = log.sweepAtStart();
    expect(r?.refused).toBeUndefined();
    expect(archiveCount()).toBeLessThan(before - 2);
    expect(sealCount()).toBe(1);
    expect(notices.join('\n')).toMatch(/audit: pruned \d+ archives \(#\d+\.\.#\d+, .* \.\. .*\), recorded in entry #\d+/);
    expect(warns.join('\n')).toMatch(/more than usual/);
    expect(sweeps).toEqual([T_END]);
    expect(verifyAuditFiles(file).ok).toBe(true);
  });

  it('sweepAtStart on a log opened without `retention` fails loudly (it would silently delete nothing)', () => {
    templates.copy(dir, 'short');
    const plain = new FileAuditLog(file, JOURNAL_OPTIONS);
    expect(() => plain.sweepAtStart()).toThrow(/retention/);
  });

  it('write: no sweep inside 24 h, one at 24 h, never a timer (the clock is the only trigger)', () => {
    const log = open('short');
    log.sweepAtStart();
    expect(sweeps).toHaveLength(1);
    clock += 3_600_000;
    log.write(entry(1));
    clock += 3_600_000;
    log.write(entry(2));
    expect(sweeps).toHaveLength(1);
    clock = T_END + DAY;
    log.write(entry(3));
    expect(sweeps).toHaveLength(2);
    log.write(entry(4));
    expect(sweeps).toHaveLength(2);
  });

  it('write: a rotation triggers a sweep at once, whatever the last one', () => {
    const log = open('short');
    log.sweepAtStart();
    const before = archiveCount();
    let n = 0;
    // The clock stays inside the 24 h: only a rotation can trigger.
    while (archiveCount() === before && n < 200) log.write(entry(n++));
    expect(archiveCount()).toBeGreaterThan(before);
    expect(sweeps).toHaveLength(2);
  });

  it('a periodic sweep REFUSES an unusual plan (clock jump): nothing deleted, warned once per day with how to apply it', () => {
    const log = open('short', { intervalMs: 0 });
    log.sweepAtStart();
    const before = archiveCount();
    // A clock set 200 days forward (Q-R1: undetectable, so refused when it removes more than usual).
    clock = T_END + 200 * DAY;
    log.write(entry(1));
    log.write(entry(2));
    clock += DAY;
    log.write(entry(3));
    expect(archiveCount()).toBeGreaterThanOrEqual(before);
    expect(sealCount()).toBe(0);
    const refusals = warns.filter((w) => /more than usual/.test(w));
    expect(refusals[0]).toMatch(/machine stop/);
    // Every write was due (intervalMs 0): the same text is told once on the first day (2 writes) and once more the next day.
    expect(refusals).toHaveLength(2);
  });

  it('a sweep that throws never fails the write: the line is appended, the cause is warned once per day, with the next step', () => {
    const log = open('short', {
      intervalMs: 0,
      beforeSweep: () => {
        throw new Error('last-use.json cannot be written');
      },
    });
    const head = log.lastSeq();
    log.write(entry(1));
    log.write(entry(2));
    expect(log.lastSeq()).toBe(head + 2);
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain('last-use.json cannot be written');
    expect(warns[0]).toMatch(/machine audit verify/);
    clock += DAY;
    log.write(entry(3));
    expect(warns).toHaveLength(2);
    // The chain is intact.
    expect(verifyAuditFiles(file).ok).toBe(true);
  });

  it('an afterSweep that throws is a warning, never a failure of the write', () => {
    const log = open('short', {
      afterSweep: () => {
        throw new Error('wake log busy');
      },
    });
    expect(() => log.sweepAtStart()).not.toThrow();
    expect(warns.join('\n')).toContain('wake log busy');
  });

  it('beforeSweep gives the seq the usage stats are durable up to: an archive above it is kept (with the reason warned)', () => {
    const log = open('short', { beforeSweep: () => 0 });
    clock = T_END + 100 * DAY;
    const r = log.sweepAtStart();
    expect(r?.deleted).toBe(0);
    expect(warns.join('\n')).toMatch(/last-use\.json/);
    expect(sealCount()).toBe(0);
  });

  it('a delete that fails in a sweep is warned with the file and cause, the log stays verifiable, and the next trigger retries', () => {
    let fail = true;
    const log = open('short', {
      unlink: (path) => {
        if (fail && path.endsWith('.log')) {
          throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
        }
        rmSync(path);
      },
    });
    clock = T_END + 5 * DAY;
    log.sweepAtStart();
    const stuck = warns.filter((w) => /EBUSY/.test(w));
    expect(stuck).toHaveLength(1);
    expect(stuck[0]).toContain(auditLayout(file).archiveDir);
    const stuckPath = /could not delete (.+?) \(EBUSY/.exec(stuck[0] as string)?.[1] as string;
    expect(existsSync(stuckPath)).toBe(true);
    expect(sealCount()).toBe(1);
    expect(verifyAuditFiles(file).ok).toBe(true);
    fail = false;
    clock += DAY;
    log.write(entry(1));
    // The sealed deletion is finished without a second seal for it (a newer archive may have aged meanwhile).
    expect(existsSync(stuckPath)).toBe(false);
    expect(verifyAuditFiles(file).ok).toBe(true);
  });
});
