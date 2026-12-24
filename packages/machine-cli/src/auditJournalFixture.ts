import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileAuditLog } from './stores.js';

// Test fixture: a generated audit journal, 4 entries a day, about 13 entries (3 days) per archive, the last entry at JOURNAL_END. A write costs tens of
// ms on Windows: each variant is generated once, lazily, then copied into the temp dir of each test. Never real time.

export const DAY_MS = 86_400_000;
export const JOURNAL_END = Date.UTC(2027, 0, 1, 12, 0, 0);
export const JOURNAL_SOURCE = '11111111-1111-4111-8111-111111111111';
const PER_DAY = 4;
const noop = (): void => undefined;

export const JOURNAL_OPTIONS = { segmentMaxBytes: 6000, keepTailLines: 2, onNotice: noop } as const;

/**
 * `long`: 120 days (at JOURNAL_END about 30 days are past the retention: a catch-up). `short`: 90 days (nothing is past the retention at JOURNAL_END, one
 * more archive ages every 3 days: the daily sweep). `noTs`: entries without a time.
 */
export type JournalVariant = 'long' | 'short' | 'noTs';
const DAYS: Record<JournalVariant, number> = { long: 120, short: 90, noTs: 25 };

/** Writes the journal into `<root>/<file>` (default audit.log). */
export function generateJournal(root: string, variant: JournalVariant, file = 'audit.log'): void {
  const log = new FileAuditLog(join(root, file), JOURNAL_OPTIONS);
  const total = DAYS[variant] * PER_DAY;
  for (let i = 0; i < total; i++) {
    const ts = new Date(JOURNAL_END - (total - 1 - i) * (DAY_MS / PER_DAY)).toISOString();
    log.write({ ...(variant === 'noTs' ? {} : { ts }), event: 'refused', source: JOURNAL_SOURCE, reason: 'not-listed', id: `i${i}`, shell: 'sh', command: `echo ${i}`, pad: 'x'.repeat(20) });
  }
}

export interface JournalTemplates {
  /** Copies a variant into `into` (an existing dir with no audit file). */
  copy(into: string, variant: JournalVariant): void;
  dispose(): void;
}

export function makeJournalTemplates(file = 'audit.log'): JournalTemplates {
  const made = new Map<JournalVariant, string>();
  return {
    copy: (into, variant) => {
      let from = made.get(variant);
      if (from === undefined) {
        from = mkdtempSync(join(tmpdir(), 'machine-journal-tpl-'));
        generateJournal(from, variant, file);
        made.set(variant, from);
      }
      cpSync(from, into, { recursive: true });
    },
    dispose: () => {
      for (const dir of made.values()) rmSync(dir, { recursive: true, force: true });
    },
  };
}
