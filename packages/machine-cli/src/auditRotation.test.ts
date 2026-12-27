import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { verifyAuditChain } from '@wadeck-app/machine-core';
import { FileAuditLog } from './stores.js';
import { listArchives, auditLayout, verifyAuditFiles } from './auditStore.js';

// Stage 2 of the audit log rotation (audit-rotation.md, ROT-1..ROT-14): the files. Small limits make a rotation cheap to provoke.

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-audit-rot-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const SMALL = { segmentMaxBytes: 6000, keepTailLines: 5, onNotice: () => undefined };
const lines = (file: string): string[] => readFileSync(file, 'utf8').replace(/\n$/, '').split('\n');
const events = (file: string): unknown[] => lines(file).map((l) => (JSON.parse(l) as { entry: { n?: number; event: string } }).entry);
const fill = (log: FileAuditLog, from: number, to: number): void => {
  for (let i = from; i < to; i++) log.write({ event: 'tick', n: i, pad: 'x'.repeat(100) });
};
/** Every `n` written, in order, read across the archives and the active segment. */
function allTicks(file: string): number[] {
  const layout = auditLayout(file);
  const out: number[] = [];
  const read = (p: string): void => {
    for (const l of lines(p)) {
      const e = (JSON.parse(l) as { entry: { event: string; n?: number } }).entry;
      if (e.event === 'tick') {
        out.push(e.n as number);
      }
    }
  };
  for (const a of listArchives(layout).archives) read(a.path);
  read(file);
  return out;
}
const range = (a: number, b: number): number[] => Array.from({ length: b - a }, (_, i) => a + i);

describe('rotation at the size limit', () => {
  it('archives all but the newest lines, seals the cut inside the chain and keeps the chain verifiable across files', () => {
    const file = join(dir, 'audit.log');
    const log = new FileAuditLog(file, SMALL);
    fill(log, 0, 80);
    const { archives } = listArchives(auditLayout(file));
    expect(archives.length).toBeGreaterThan(0);
    expect(archives[0]?.name).toMatch(/^audit\.0000000000-\d{10}\.log$/);
    expect(existsSync(join(dir, 'audit-archive', `${archives[0]?.name}.meta.json`))).toBe(true);
    const active = events(file) as { event: string; archive?: string }[];
    expect(active[0]?.event === 'audit-rotated' || active.some((e) => e.event === 'audit-rotated')).toBe(true);
    expect(allTicks(file)).toEqual(range(0, 80));
    const result = verifyAuditFiles(file);
    expect(result.ok).toBe(true);
  });

  it('continues seq and prev after a reopen, and the active segment alone does not verify as a whole log (old builds refuse)', () => {
    const file = join(dir, 'audit.log');
    fill(new FileAuditLog(file, SMALL), 0, 80);
    const again = new FileAuditLog(file, SMALL);
    fill(again, 80, 90);
    expect(allTicks(file)).toEqual(range(0, 90));
    expect(verifyAuditFiles(file).ok).toBe(true);
    // ROT-14: what an old build runs (a chain that starts at entry 1) rejects the rotated active segment at its first line.
    const old = verifyAuditChain(lines(file));
    expect(old.ok).toBe(false);
    expect(() => new FileAuditLog(file)).not.toThrow();
  });

  it('uses the wake log folder for wake-audit.log', () => {
    const file = join(dir, 'wake-audit.log');
    fill(new FileAuditLog(file, SMALL), 0, 80);
    expect(readdirSync(join(dir, 'wake-audit-archive')).some((f) => /^wake-audit\.\d{10}-\d{10}\.log$/.test(f))).toBe(true);
    expect(existsSync(join(dir, 'audit-archive'))).toBe(false);
    expect(verifyAuditFiles(file).ok).toBe(true);
  });
});

describe('crash at each step of a rotation', () => {
  for (let step = 1; step <= 6; step++) {
    it(`a crash before step ${step} leaves a log that reopens, verifies, and has no entry lost or duplicated`, () => {
      const file = join(dir, 'audit.log');
      const log = new FileAuditLog(file, { ...SMALL, rotationStepHook: (n) => { if (n === step) {
        throw new Error('simulated crash');
      } } });
      let crashed = 0;
      for (let i = 0; i < 80 && crashed === 0; i++) {
        try {
          log.write({ event: 'tick', n: i, pad: 'x'.repeat(100) });
        } catch {
          crashed = i + 1;
        }
      }
      expect(crashed).toBeGreaterThan(0);
      // The entry being written when the crash happened was refused (audit-unavailable): it is not in the log.
      const reopened = new FileAuditLog(file, SMALL);
      expect(existsSync(join(dir, 'audit-archive')) ? readdirSync(join(dir, 'audit-archive')).filter((f) => f.endsWith('.part')) : []).toEqual([]);
      expect(existsSync(`${file}.next`)).toBe(false);
      fill(reopened, 1000, 1010);
      const ticks = allTicks(file);
      expect(ticks).toEqual([...range(0, crashed - 1), ...range(1000, 1010)]);
      expect(verifyAuditFiles(file).ok).toBe(true);
    });
  }
});

describe('opening a rotated log', () => {
  it('refuses when the newest archive is gone (the active segment points to nothing), naming the fix', () => {
    const file = join(dir, 'audit.log');
    fill(new FileAuditLog(file, SMALL), 0, 80);
    const { archives } = listArchives(auditLayout(file));
    rmSync(archives[archives.length - 1]?.path as string);
    rmSync(`${archives[archives.length - 1]?.path as string}.meta.json`);
    expect(listArchives(auditLayout(file)).archives.length).toBeGreaterThan(0);
    expect(() => new FileAuditLog(file, SMALL)).toThrow(/missing/);
  });

  it('opens, with a warning, when the junction between two OLD archives is broken', () => {
    const file = join(dir, 'audit.log');
    fill(new FileAuditLog(file, { segmentMaxBytes: 3000, keepTailLines: 3 }), 0, 120);
    const { archives } = listArchives(auditLayout(file));
    expect(archives.length).toBeGreaterThanOrEqual(3);
    rmSync(archives[1]?.path as string);
    const log = new FileAuditLog(file, { segmentMaxBytes: 3000, keepTailLines: 3, onNotice: () => undefined });
    expect(log.warnings.join('\n')).toMatch(/audit\.\d{10}-\d{10}\.log/);
  });

  it('warns above 20 archives and never deletes one', () => {
    const file = join(dir, 'audit.log');
    const log = new FileAuditLog(file, { segmentMaxBytes: 800, keepTailLines: 1, onNotice: () => undefined });
    fill(log, 0, 140);
    const n = listArchives(auditLayout(file)).archives.length;
    expect(n).toBeGreaterThan(20);
    expect(new FileAuditLog(file, { segmentMaxBytes: 800, keepTailLines: 1, onNotice: () => undefined }).warnings.join('\n')).toMatch(/above 20.*machine audit prune --keep 20/);
    expect(allTicks(file)).toEqual(range(0, 140));
  });
});

describe('migration of an oversized single log', () => {
  function bigLog(file: string, count: number): string {
    // Written by a build that does not know segments: every line chained from the start.
    const log = new FileAuditLog(file, { segmentMaxBytes: 1_000_000_000 });
    fill(log, 0, count);
    return readFileSync(file, 'utf8');
  }

  it('splits into pieces, byte for byte, with the sha256 recorded, the seal chained and a loud notice', () => {
    const file = join(dir, 'audit.log');
    const original = bigLog(file, 120);
    const notices: string[] = [];
    const log = new FileAuditLog(file, { segmentMaxBytes: 6000, keepTailLines: 5, onNotice: (t) => notices.push(t) });
    expect(notices.join('\n')).toMatch(/audit: migrated audit\.log \(120 entries, .* into \d+ segments of at most/);
    const { archives } = listArchives(auditLayout(file));
    const active = lines(file);
    const joined = `${archives.map((a) => readFileSync(a.path, 'utf8')).join('')}${active.slice(0, 5).join('\n')}\n`;
    expect(joined).toBe(original.split('\n').slice(0, -1).slice(0, 120).join('\n') + '\n');
    const meta = JSON.parse(readFileSync(join(dir, 'audit-archive', 'migration.json'), 'utf8')) as { originalSha256: string; originalEntries: number; completed: boolean };
    expect(meta.originalSha256).toBe(createHash('sha256').update(original).digest('hex'));
    expect(meta.originalEntries).toBe(120);
    expect(meta.completed).toBe(true);
    expect((events(file).at(-1) as { event: string }).event).toBe('audit-migrated');
    expect(verifyAuditFiles(file).ok).toBe(true);
    log.write({ event: 'after' });
    expect(verifyAuditFiles(file).ok).toBe(true);
  });

  it('refuses a broken original and leaves it untouched', () => {
    const file = join(dir, 'audit.log');
    const original = bigLog(file, 120);
    const broken = original.replace('"n":50,', '"n":51,');
    writeFileSync(file, broken);
    expect(() => new FileAuditLog(file, { segmentMaxBytes: 6000, keepTailLines: 5 })).toThrow(/line 51|modified|broken/);
    expect(readFileSync(file, 'utf8')).toBe(broken);
    expect(existsSync(join(dir, 'audit-archive'))).toBe(false);
  });

  it('a crash after the pieces are renamed and before the active file is replaced is completed at the next open', () => {
    const file = join(dir, 'audit.log');
    bigLog(file, 120);
    expect(() => new FileAuditLog(file, { segmentMaxBytes: 6000, keepTailLines: 5, migrationStepHook: (n) => { if (n === 5) {
      throw new Error('simulated crash');
    } } })).toThrow(/simulated crash/);
    const log = new FileAuditLog(file, { segmentMaxBytes: 6000, keepTailLines: 5, onNotice: () => undefined });
    log.write({ event: 'after' });
    expect(allTicks(file)).toEqual(range(0, 120));
    expect(verifyAuditFiles(file).ok).toBe(true);
  });

  it('a crash before anything is renamed leaves the original whole', () => {
    const file = join(dir, 'audit.log');
    const original = bigLog(file, 120);
    expect(() => new FileAuditLog(file, { segmentMaxBytes: 6000, keepTailLines: 5, migrationStepHook: (n) => { if (n === 4) {
      throw new Error('simulated crash');
    } } })).toThrow(/simulated crash/);
    expect(readFileSync(file, 'utf8')).toBe(original);
    const log = new FileAuditLog(file, { segmentMaxBytes: 6000, keepTailLines: 5, onNotice: () => undefined });
    expect(allTicks(file)).toEqual(range(0, 120));
    expect(log.warnings).toEqual([]);
  });
});

describe('verifyAuditFiles', () => {
  it('names the archive and the entry of an edited body', () => {
    const file = join(dir, 'audit.log');
    fill(new FileAuditLog(file, SMALL), 0, 80);
    const first = listArchives(auditLayout(file)).archives[0];
    writeFileSync(first?.path as string, readFileSync(first?.path as string, 'utf8').replace('"n":3,', '"n":4,'));
    const r = verifyAuditFiles(file);
    expect(r.ok).toBe(false);
    expect(r.problems.map((p) => p.message).join('\n')).toContain(first?.name);
  });

  it('a stray file in the archive folder is a warning, not a failure', () => {
    const file = join(dir, 'audit.log');
    fill(new FileAuditLog(file, SMALL), 0, 80);
    mkdirSync(join(dir, 'audit-archive'), { recursive: true });
    writeFileSync(join(dir, 'audit-archive', 'notes.log'), 'x');
    const r = verifyAuditFiles(file);
    expect(r.ok).toBe(true);
    expect(r.warnings.join('\n')).toContain('notes.log');
  });

  it('a log that never rotated verifies like before', () => {
    const file = join(dir, 'audit.log');
    fill(new FileAuditLog(file, SMALL), 0, 3);
    expect(verifyAuditFiles(file).ok).toBe(true);
    appendFileSync(file, '{"seq":3,"prev":"x","entry":{},"hash":"y"}\n');
    expect(verifyAuditFiles(file).ok).toBe(false);
  });
});
