import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DAY_MS, JOURNAL_END, makeJournalTemplates, type JournalTemplates } from './auditJournalFixture.js';
import { auditLayout, listArchives, verifyAuditFiles } from './auditStore.js';
import { startMachineDaemon } from './daemonEntry.js';
import { initMachine } from './identity.js';

// WP A6 (MACH-226): the daemon wiring. At start (Q-S2) the archives older than 90 days of audit.log AND wake-audit.log are deleted, with a line of the
// daemon log each; the clock is injected (auditNow).

let audit: JournalTemplates;
let wake: JournalTemplates;
beforeAll(() => {
  audit = makeJournalTemplates('audit.log');
  wake = makeJournalTemplates('wake-audit.log');
});
afterAll(() => {
  audit.dispose();
  wake.dispose();
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-daemon-retention-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const sealCount = (file: string): number => readFileSync(file, 'utf8').split('\n').filter((l) => l.includes('"event":"audit-pruned"')).length;

describe('the daemon deletes the archives past the retention at start', { timeout: 120_000 }, () => {
  it('audit.log (a catch-up of about 30 days: applied and warned as unusual) and wake-audit.log, each recorded, the logs verify, the usage stats unharmed', async () => {
    initMachine(dir, 'desktop');
    audit.copy(dir, 'long');
    wake.copy(dir, 'short');
    const auditFile = join(dir, 'audit.log');
    const wakeFile = join(dir, 'wake-audit.log');
    const auditBefore = listArchives(auditLayout(auditFile)).archives.length;
    const wakeBefore = listArchives(auditLayout(wakeFile)).archives.length;
    const lines: string[] = [];
    const daemon = await startMachineDaemon(dir, { port: 0, peerPort: 0, peerHost: '127.0.0.1', version: 'v', log: (l) => lines.push(l), auditNow: () => new Date(JOURNAL_END + 10 * DAY_MS) });
    try {
      expect(listArchives(auditLayout(auditFile)).archives.length).toBeLessThan(auditBefore - 2);
      expect(sealCount(auditFile)).toBe(1);
      expect(listArchives(auditLayout(wakeFile)).archives.length).toBeLessThan(wakeBefore);
      expect(sealCount(wakeFile)).toBe(1);
      const text = lines.join('\n');
      expect(text).toMatch(/audit: pruned \d+ archives \(#\d+\.\.#\d+, .*\), recorded in entry #\d+/);
      expect(text).toMatch(/\[warn\] a sweep removed more than usual/);
      expect(text).toMatch(/wake audit: pruned \d+ archive/);
      // The stats file was written before the sweep (the guard) and still opens.
      expect(existsSync(join(dir, 'last-use.json'))).toBe(true);
    } finally {
      await daemon.stop();
    }
    expect(verifyAuditFiles(auditFile).ok).toBe(true);
    expect(verifyAuditFiles(wakeFile).ok).toBe(true);
    // The next start finds nothing to do and says nothing about deleting.
    const again: string[] = [];
    const second = await startMachineDaemon(dir, { port: 0, peerPort: 0, peerHost: '127.0.0.1', version: 'v', log: (l) => again.push(l), auditNow: () => new Date(JOURNAL_END + 10 * DAY_MS) });
    await second.stop();
    expect(again.join('\n')).not.toMatch(/pruned \d+ archive/);
    expect(sealCount(auditFile)).toBe(1);
  });

  it('a daemon with no archive past the retention deletes nothing and says nothing', async () => {
    initMachine(dir, 'desktop');
    audit.copy(dir, 'short');
    const auditFile = join(dir, 'audit.log');
    const before = listArchives(auditLayout(auditFile)).archives.length;
    const lines: string[] = [];
    const daemon = await startMachineDaemon(dir, { port: 0, peerPort: 0, peerHost: '127.0.0.1', version: 'v', log: (l) => lines.push(l), auditNow: () => new Date(JOURNAL_END) });
    await daemon.stop();
    expect(listArchives(auditLayout(auditFile)).archives).toHaveLength(before);
    expect(lines.join('\n')).not.toMatch(/pruned \d+ archive|older than 90/);
  });
});
