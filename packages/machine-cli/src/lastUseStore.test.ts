import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { lastUseKey } from '@wadeck-app/machine-core';
import { auditLayout, listArchives } from './auditStore.js';
import { LAST_USE_MAX_AGE_DAYS, LAST_USE_MAX_KEYS, LastUseStore, readLastUse, type LastUseOptions } from './lastUseStore.js';
import { FileAuditLog } from './stores.js';

// WP A2 (spec section 3.6, tests 3, 4, 5, 8): the usage stats store.

const PEER = '22222222-2222-4222-8222-222222222222';
const T0 = Date.UTC(2026, 10, 21, 12, 0, 0);
const iso = (ms: number): string => new Date(ms).toISOString();
let dir: string;
let auditFile: string;
let file: string;
let warnings: string[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-last-use-'));
  auditFile = join(dir, 'audit.log');
  file = join(dir, 'last-use.json');
  warnings = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

type Timer = { fn: () => void; ms: number };
function harness(startMs = T0): { clock: { now: number }; timers: Timer[]; opts: LastUseOptions } {
  const clock = { now: startMs };
  const timers: Timer[] = [];
  return {
    clock,
    timers,
    opts: { now: () => clock.now, warn: (t: string) => warnings.push(t), setTimer: (fn: () => void, ms: number) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => undefined },
  };
}
const accepted = (i: number, command = `echo ${i}`): Record<string, string> => ({ ts: iso(T0 + i * 1000), event: 'accepted', source: PEER, id: `i${i}`, shell: 'sh', command });
function journal(count: number, options: { segmentMaxBytes?: number; keepTailLines?: number } = {}): FileAuditLog {
  const log = new FileAuditLog(auditFile, { onNotice: () => undefined, ...options });
  for (let i = 0; i < count; i++) log.write(accepted(i));
  return log;
}
const open = (h = harness()): LastUseStore => LastUseStore.open(file, auditFile, h.opts);

describe('opening: first run, rebuild, catch-up', () => {
  it('first run without a file rebuilds from the whole journal, says so, writes the file (0600)', () => {
    journal(5);
    const store = open();
    expect(store.size).toBe(5);
    expect(store.throughSeq).toBe(4);
    expect(store.incompleteBefore).toBeNull();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(file);
    expect(warnings[0]).toMatch(/built from 5 audit entries/);
    expect(existsSync(file)).toBe(true);
    if (process.platform !== 'win32') {
      expect(statSync(file).mode & 0o777).toBe(0o600);
    }
    expect(readLastUse(file)).toMatchObject({ ok: true, data: { v: 1, throughSeq: 4, incompleteBefore: null } });
  });

  it('first run with a journal that no longer starts at entry 1 sets incompleteBefore to the first retained entry', () => {
    journal(120, { segmentMaxBytes: 6000, keepTailLines: 5 });
    const oldest = listArchives(auditLayout(auditFile)).archives[0];
    rmSync(oldest?.path as string);
    const store = open();
    expect(store.incompleteBefore).not.toBeNull();
    expect(Date.parse(store.incompleteBefore as string)).toBeGreaterThan(T0);
    expect(warnings[0]).toMatch(/no use before/);
  });

  it('a corrupt file is rebuilt with a warning that names the file, the cause, the fix and what was rebuilt', () => {
    journal(3);
    writeFileSync(file, '{ not json');
    const store = open();
    expect(store.size).toBe(3);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(file);
    expect(warnings[0]).toMatch(/not valid JSON/);
    expect(warnings[0]).toMatch(/rebuilt from 3 audit entries/);
    expect(warnings[0]).toMatch(/no use is lost/);
  });

  it('an unknown version is rebuilt, never read as "never used"', () => {
    journal(3);
    writeFileSync(file, JSON.stringify({ v: 2, throughSeq: 2, incompleteBefore: null, uses: {} }));
    const store = open();
    expect(store.size).toBe(3);
    expect(warnings[0]).toMatch(/version 2/);
  });

  it('a file behind the journal is caught up from throughSeq, without a warning', () => {
    const log = journal(3);
    open().close();
    warnings.length = 0;
    for (let i = 3; i < 8; i++) log.write(accepted(i));
    const store = open();
    expect(store.size).toBe(8);
    expect(store.throughSeq).toBe(7);
    expect(store.replayed).toBe(5);
    expect(warnings).toEqual([]);
  });

  it('a crash between the audit line and the flush loses nothing after the restart', () => {
    const log = journal(2);
    const h = harness();
    const first = LastUseStore.open(file, auditFile, h.opts);
    first.close();
    warnings.length = 0;
    log.write(accepted(2, 'late'));
    first.recordAccepted(accepted(2, 'late'), log.lastSeq());
    // no flush: the process dies here
    const second = LastUseStore.open(file, auditFile, harness().opts);
    expect(second.get(PEER, 'sh', 'late')).toBe((T0 + 2000) / 1000);
  });

  it('a second start does not replay what is folded in', () => {
    journal(4);
    open().close();
    warnings.length = 0;
    const again = open();
    expect(again.replayed).toBe(0);
    expect(warnings).toEqual([]);
  });

  it('a watermark ahead of the journal (the journal was replaced) is rebuilt with a warning', () => {
    journal(3);
    writeFileSync(file, `${JSON.stringify({ v: 1, throughSeq: 500, incompleteBefore: null, uses: { [lastUseKey(PEER, 'sh', 'ghost')]: 1 } })}\n`);
    const store = open();
    expect(store.size).toBe(3);
    expect(warnings[0]).toContain(file);
    expect(warnings[0]).toMatch(/#501/);
  });
});

describe('record and flush', () => {
  it('records the newest time per tuple, uses the template for a typed entry', () => {
    const h = harness();
    const store = LastUseStore.open(file, auditFile, h.opts);
    store.recordAccepted({ ...accepted(1), template: 'echo <j:n>' }, 0);
    store.recordAccepted(accepted(2), 1);
    expect(store.get(PEER, 'sh', 'echo <j:n>')).toBe((T0 + 1000) / 1000);
    expect(store.get(PEER, 'sh', 'echo 1')).toBeUndefined();
    expect(store.throughSeq).toBe(1);
  });

  it('flush is debounced: a record writes at most every 60 s, the timer writes the rest', () => {
    const h = harness();
    const store = LastUseStore.open(file, auditFile, h.opts);
    const before = readFileSync(file, 'utf8');
    h.clock.now += 1000;
    store.recordAccepted(accepted(1), 0);
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(h.timers).toHaveLength(1);
    expect(h.timers[0]?.ms).toBeLessThanOrEqual(60_000);
    store.recordAccepted(accepted(2), 1);
    expect(h.timers).toHaveLength(1);
    h.clock.now += 60_000;
    h.timers[0]?.fn();
    expect(readLastUse(file)).toMatchObject({ ok: true, data: { throughSeq: 1 } });
    // 60 s after the last flush the next record writes at once
    h.clock.now += 60_000;
    store.recordAccepted(accepted(3), 2);
    expect(readLastUse(file)).toMatchObject({ ok: true, data: { throughSeq: 2 } });
  });

  it('close flushes what is pending', () => {
    const h = harness();
    const store = LastUseStore.open(file, auditFile, h.opts);
    h.clock.now += 1000;
    store.recordAccepted(accepted(1), 0);
    store.close();
    expect(readLastUse(file)).toMatchObject({ ok: true, data: { throughSeq: 0 } });
  });

  it('a flush failure never throws, is warned once with the path and the fix, and the next flush retries', () => {
    const h = harness();
    const store = LastUseStore.open(file, auditFile, h.opts);
    rmSync(file);
    mkdirSync(file);
    warnings.length = 0;
    h.clock.now += 61_000;
    expect(() => store.recordAccepted(accepted(1), 0)).not.toThrow();
    h.clock.now += 61_000;
    expect(() => store.recordAccepted(accepted(2), 1)).not.toThrow();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(file);
    expect(warnings[0]).toMatch(/Fix:/);
    expect(warnings[0]).toMatch(/audit log/);
    rmSync(file, { recursive: true });
    h.clock.now += 61_000;
    store.recordAccepted(accepted(3), 2);
    expect(readLastUse(file)).toMatchObject({ ok: true, data: { throughSeq: 2 } });
  });
});

describe('size bound', () => {
  it('keeps at most 2000 keys, drops the oldest use, warns once a day and says the history is incomplete since then', () => {
    const h = harness();
    const store = LastUseStore.open(file, auditFile, h.opts);
    warnings.length = 0;
    for (let i = 0; i < LAST_USE_MAX_KEYS + 3; i++) store.recordAccepted({ ...accepted(i, `cmd ${i}`), ts: iso(T0 + i * 1000) }, i);
    expect(store.size).toBe(LAST_USE_MAX_KEYS);
    expect(store.get(PEER, 'sh', 'cmd 0')).toBeUndefined();
    expect(store.get(PEER, 'sh', `cmd ${LAST_USE_MAX_KEYS + 2}`)).toBeDefined();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(file);
    expect(store.incompleteBefore).not.toBeNull();
    // the next day it is said again
    h.clock.now += 86_400_000 + 1000;
    store.recordAccepted({ ...accepted(9999, 'one more'), ts: iso(h.clock.now) }, 9999);
    expect(warnings).toHaveLength(2);
  });

  it('a key not used for 400 days is dropped at the flush and the page is told "no use known since"', () => {
    const h = harness();
    const store = LastUseStore.open(file, auditFile, h.opts);
    store.recordAccepted({ ...accepted(0, 'ancient'), ts: iso(T0) }, 0);
    h.clock.now = T0 + (LAST_USE_MAX_AGE_DAYS + 1) * 86_400_000;
    store.recordAccepted({ ...accepted(1, 'fresh'), ts: iso(h.clock.now) }, 1);
    store.flush();
    expect(store.get(PEER, 'sh', 'ancient')).toBeUndefined();
    expect(store.get(PEER, 'sh', 'fresh')).toBeDefined();
    expect(store.incompleteBefore).not.toBeNull();
  });
});

describe('readLastUse (the reader of the Allowed page)', () => {
  it('missing, corrupt and unknown version are said with the path and the fix, never read as empty', () => {
    const missing = readLastUse(file);
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.kind).toBe('missing');
      expect(missing.message).toContain(file);
      expect(missing.message).toContain('machine daemon');
    }
    writeFileSync(file, '{ nope');
    const corrupt = readLastUse(file);
    expect(corrupt.ok).toBe(false);
    if (!corrupt.ok) {
      expect(corrupt.kind).toBe('corrupt');
    }
    writeFileSync(file, JSON.stringify({ v: 9, throughSeq: 0, incompleteBefore: null, uses: {} }));
    const version = readLastUse(file);
    expect(version.ok).toBe(false);
    if (!version.ok) {
      expect(version.message).toMatch(/version 9/);
    }
  });
});
