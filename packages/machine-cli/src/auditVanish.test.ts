import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { auditLinesNewestFirst, createCountCache, openActivityLogs } from './activityLogs.js';
import { auditLayout, listArchives, verifyAuditFiles } from './auditStore.js';
import { FileAuditLog } from './stores.js';

// WP A3 (D-7-8, D-7-9): an archive deleted between the listing and the read is the end of the history, never an error.

let dir: string;
let auditFile: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-audit-vanish-'));
  auditFile = join(dir, 'audit.log');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const T0 = Date.UTC(2026, 10, 21, 12, 0, 0);
function rotatedLog(count = 120): void {
  const log = new FileAuditLog(auditFile, { segmentMaxBytes: 6000, keepTailLines: 5, onNotice: () => undefined });
  for (let i = 0; i < count; i++) log.write({ ts: new Date(T0 + i * 1000).toISOString(), event: 'refused', source: '11111111-1111-4111-8111-111111111111', reason: 'not-listed', id: `i${i}`, shell: 'sh', command: `echo ${i}`, pad: 'x'.repeat(80) });
}
/** What a daemon sweep does to the oldest archive: the file and its sidecar are gone. */
function removeOldest(): string {
  const oldest = listArchives(auditLayout(auditFile)).archives[0];
  if (oldest === undefined) {
    throw new Error('the fixture has no archive');
  }
  rmSync(oldest.path);
  rmSync(`${oldest.path}.meta.json`, { force: true });
  return oldest.name;
}

describe('readers meet an archive deleted after they listed it', () => {
  it('Activity lines: the history ends where the archive was, no error', () => {
    rotatedLog();
    const logs = openActivityLogs(dir, createCountCache(), auditFile);
    removeOldest();
    const lines = [...logs.sources.auditLines('page')];
    expect(lines.length).toBeGreaterThan(5);
  });

  it('Activity totals: a vanished archive counts for nothing and does not claim a "recounted" sidecar', () => {
    rotatedLog();
    const logs = openActivityLogs(dir, createCountCache(), auditFile);
    const name = removeOldest();
    const known = logs.sources.knownRows;
    if (known === undefined) {
      throw new Error('the sources have no knownRows');
    }
    expect(() => known()).not.toThrow();
    expect(logs.notes.join('\n')).not.toContain(name);
  });

  it('auditLinesNewestFirst (Allowed, deliveryConfirmed) goes on after the archive vanished mid-iteration', () => {
    rotatedLog();
    const it = auditLinesNewestFirst(auditFile, () => undefined);
    it.next();
    removeOldest();
    expect([...it].length).toBeGreaterThan(0);
  });

  it('machine audit verify re-lists once, says the archive was pruned during the read and does not fail', () => {
    rotatedLog();
    let name = '';
    const r = verifyAuditFiles(auditFile, { onListed: () => { name = removeOldest(); } });
    expect(r.ok).toBe(true);
    expect(r.infos.join('\n')).toContain(name);
    expect(r.infos.join('\n')).toMatch(/pruned during the read/);
  });

  it('verify: an archive that is still listed but cannot be read is still an error naming the file', () => {
    rotatedLog();
    const first = listArchives(auditLayout(auditFile)).archives[0];
    expect(first).toBeDefined();
    // a directory in place of the file: ENOENT is not the cause, EISDIR is
    rmSync(first?.path as string);
    mkdirSync(first?.path as string);
    expect(() => verifyAuditFiles(auditFile)).toThrow(/audit\.0000000000/);
  });
});
