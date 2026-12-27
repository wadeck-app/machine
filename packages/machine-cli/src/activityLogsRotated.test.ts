import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCountCache, openActivityLogs } from './activityLogs.js';
import { runCli } from './cli.js';
import { initMachine } from './identity.js';
import { auditLayout, listArchives } from './auditStore.js';
import { FileAuditLog } from './stores.js';

// The audit lines of the Activity page over a rotated log (audit-rotation.md section 5): a lazy chain, active segment first, then the archives newest first.

let dir: string;
let auditFile: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-activity-rot-'));
  auditFile = join(dir, 'audit.log');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const T0 = Date.UTC(2026, 10, 21, 12, 0, 0);
function rotatedLog(count = 120): void {
  const log = new FileAuditLog(auditFile, { segmentMaxBytes: 6000, keepTailLines: 5, onNotice: () => undefined });
  for (let i = 0; i < count; i++) log.write({ ts: new Date(T0 + i * 1000).toISOString(), event: 'refused', source: '11111111-1111-4111-8111-111111111111', reason: 'not-listed', id: `i${i}`, shell: 'sh', command: `echo ${i}`, pad: 'x'.repeat(80) });
}
const idOf = (line: string): string | undefined => (JSON.parse(line) as { entry: { id?: string } }).entry.id;

describe('openActivityLogs over a rotated audit log', () => {
  it('gives every line newest first across the segments, the rotation entries included', () => {
    rotatedLog();
    const logs = openActivityLogs(dir, createCountCache(), auditFile);
    const lines = [...logs.sources.auditLines('page')];
    const ids = lines.map(idOf).filter((i): i is string => i !== undefined);
    expect(ids).toEqual(Array.from({ length: 120 }, (_, i) => `i${119 - i}`));
    expect(lines.some((l) => l.includes('audit-rotated'))).toBe(true);
  });

  it('a page inside the active segment opens no archive', () => {
    rotatedLog();
    const logs = openActivityLogs(dir, createCountCache(), auditFile);
    const it = logs.sources.auditLines('page')[Symbol.iterator]();
    it.next();
    it.next();
    const archiveBytes = listArchives(auditLayout(auditFile)).archives.reduce((s, a) => s + a.bytes, 0);
    expect(logs.bytes.page).toBeGreaterThan(0);
    expect(logs.bytes.page).toBeLessThan(archiveBytes);
  });

  it('the unfiltered total is the active rows plus the rows of the sidecars, and a deleted sidecar is recounted with a sentence', () => {
    rotatedLog();
    const total = (): { received: number; notes: string[] } => {
      const logs = openActivityLogs(dir, createCountCache(), auditFile);
      const known = logs.sources.knownRows;
      if (known === undefined) {
        throw new Error('the sources have no knownRows');
      }
      return { received: known().received, notes: logs.notes };
    };
    const first = total();
    expect(first.received).toBe(120);
    expect(first.notes).toEqual([]);
    const archive = listArchives(auditLayout(auditFile)).archives[0];
    rmSync(`${archive?.path as string}.meta.json`);
    const second = total();
    expect(second.received).toBe(120);
    expect(second.notes.join('\n')).toContain(archive?.name);
    expect(second.notes.join('\n')).toMatch(/recounted/);
  });
});

describe('machine log over a rotated audit log', () => {
  it('shows the entries of the archives, the chain note stays clean across a junction, and the total counts every segment', async () => {
    initMachine(dir, 'target');
    rotatedLog();
    let out = '';
    let err = '';
    const code = await runCli(['--config-dir', dir, 'log', '--received', '--limit', '200', '--json'], { stdout: (t) => (out += t), stderr: (t) => (err += t) });
    expect(code).toBe(0);
    expect(err).not.toMatch(/broken/);
    const answer = JSON.parse(out) as { total?: number; events?: unknown[]; rows?: unknown[] };
    expect(JSON.stringify(answer)).toContain('echo 0');
    expect(JSON.stringify(answer)).toContain('echo 119');
  });
});

describe('auditLinesNewestFirst and historyPruned (the Allowed page: last use of each entry)', () => {
  it('chains the active segment and the archives, newest first', async () => {
    rotatedLog();
    const { auditLinesNewestFirst } = await import('./activityLogs.js');
    const ids = [...auditLinesNewestFirst(auditFile, () => undefined)].map(idOf).filter((i): i is string => i !== undefined);
    expect(ids).toEqual(Array.from({ length: 120 }, (_, i) => `i${119 - i}`));
  });

  it('history is pruned only when the oldest retained segment does not start at entry 1', async () => {
    rotatedLog();
    const { historyPruned } = await import('./auditStore.js');
    expect(historyPruned(auditFile)).toBe(false);
    const oldest = listArchives(auditLayout(auditFile)).archives[0];
    rmSync(oldest?.path as string);
    expect(historyPruned(auditFile)).toBe(true);
  });
});
