import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { JOURNAL_END as T_END, makeJournalTemplates, type JournalTemplates } from './auditJournalFixture.js';
import { auditLayout, listArchives, verifyAuditFiles } from './auditStore.js';
import { sweepWakeAudit, wakeAuditFile } from './wakeAudit.js';

// WP A7 (MACH-227, Q-A3): `wake-audit.log` has the same 90-day retention. Its writers are fresh instances under `<file>.lock` (the daemon holds no head of
// it), so the sweep runs under that lock on a fresh instance, never on the log of the daemon.

let templates: JournalTemplates;
beforeAll(() => {
  templates = makeJournalTemplates('wake-audit.log');
});
afterAll(() => templates.dispose());

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-wake-retention-'));
  file = wakeAuditFile(dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const archives = () => listArchives(auditLayout(file)).archives;
const sealCount = (): number => readFileSync(file, 'utf8').split('\n').filter((l) => l.includes('"event":"audit-pruned"')).length;

describe('sweepWakeAudit', { timeout: 120_000 }, () => {
  it('prunes the archives of wake-audit.log older than 90 days (own folder, own seal), under <file>.lock, and the chain verifies', () => {
    templates.copy(dir, 'long');
    const before = archives().length;
    expect(auditLayout(file).archiveDir).toBe(join(dir, 'wake-audit-archive'));
    let lockHeld = false;
    const r = sweepWakeAudit(dir, {
      onNotice: () => undefined, nowMs: T_END,
      allowUnusual: true,
      unlink: (path) => {
        lockHeld = lockHeld || existsSync(`${file}.lock`);
        unlinkSync(path);
      },
    });
    expect(r?.deleted).toBeGreaterThan(2);
    expect(archives().length).toBe(before - (r?.deleted ?? 0));
    expect(sealCount()).toBe(1);
    expect(lockHeld).toBe(true);
    expect(existsSync(`${file}.lock`)).toBe(false);
    const verified = verifyAuditFiles(file);
    expect(verified.ok, JSON.stringify(verified.problems)).toBe(true);
    // The audit.log of the daemon is not involved.
    expect(existsSync(join(dir, 'audit.log'))).toBe(false);
  });

  it('refuses an unusual plan unless confirmed (same guard as audit.log): nothing sealed, nothing deleted, the message names the wake folder', () => {
    templates.copy(dir, 'long');
    const before = archives().length;
    const r = sweepWakeAudit(dir, { onNotice: () => undefined, nowMs: T_END });
    expect(r?.refused).toContain('wake-audit-archive');
    expect(archives()).toHaveLength(before);
    expect(sealCount()).toBe(0);
  });

  it('a log that never existed is left alone: no file, no folder, no lock created', () => {
    expect(sweepWakeAudit(dir, { onNotice: () => undefined, nowMs: T_END })).toBeUndefined();
    expect(existsSync(file)).toBe(false);
    expect(existsSync(`${file}.lock`)).toBe(false);
    expect(existsSync(join(dir, 'wake-audit-archive'))).toBe(false);
  });

  it('a clock earlier than the newest entry deletes nothing and says so', () => {
    templates.copy(dir, 'short');
    const r = sweepWakeAudit(dir, { onNotice: () => undefined, nowMs: T_END - 1 });
    expect(r?.deleted).toBe(0);
    expect(r?.warnings.join('\n')).toMatch(/clock/);
  });
});
