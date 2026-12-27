import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileAuditLog } from './stores.js';
import { verifyAuditFiles } from './auditStore.js';
import { withFileLock } from './fsutil.js';

// MACH-307: several writers (the daemon, then `machine send` run by the daemon, ...) append to ONE audit.log. Every write is chained from the
// real head of the file, never from what this instance remembers (incident: two entries with seq 10546 and the same prev).

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-audit-multi-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const QUIET = { onNotice: () => undefined };
const seqs = (file: string): number[] => readFileSync(file, 'utf8').trim().split('\n').map((l) => (JSON.parse(l) as { seq: number }).seq);
const expectChain = (file: string): void => {
  const result = verifyAuditFiles(file);
  expect(result.ok, JSON.stringify(result)).toBe(true);
  const all = seqs(file);
  expect(all).toEqual(all.map((_, i) => all[0]! + i));
};

describe('two instances on one file', () => {
  it('alternating writes keep one chain with strictly increasing seq', () => {
    const file = join(dir, 'audit.log');
    const a = new FileAuditLog(file, QUIET);
    const b = new FileAuditLog(file, QUIET);
    for (let i = 0; i < 6; i++) {
      (i % 2 === 0 ? a : b).write({ event: 'tick', n: i });
    }
    expectChain(file);
    expect(seqs(file)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('a long-lived (daemon) instance appends after a line an external process wrote in between', () => {
    const file = join(dir, 'audit.log');
    const daemon = new FileAuditLog(file, { ...QUIET, lockWrites: true });
    daemon.write({ event: 'requests-peek', n: 0 });
    // What `machine send` does: its own short-lived instance, under the lock.
    withFileLock(file, () => new FileAuditLog(file, QUIET).write({ event: 'app-message-acked' }));
    daemon.write({ event: 'requests-peek', n: 1 });
    expectChain(file);
    expect(seqs(file)).toEqual([0, 1, 2]);
    expect(daemon.lastSeq()).toBe(2);
    expect(existsSync(`${file}.lock`)).toBe(false);
  });

  it('a rotation done by the other instance is followed, not forked', () => {
    const file = join(dir, 'audit.log');
    const small = { segmentMaxBytes: 6000, keepTailLines: 5, ...QUIET };
    const stale = new FileAuditLog(file, small);
    stale.write({ event: 'tick', n: -1 });
    const other = new FileAuditLog(file, small);
    for (let i = 0; i < 80; i++) {
      other.write({ event: 'tick', n: i, pad: 'x'.repeat(100) });
    }
    stale.write({ event: 'tick', n: 100 });
    stale.write({ event: 'tick', n: 101 });
    expect(verifyAuditFiles(file).ok).toBe(true);
  });

  it('its own rotation still works with writes from both instances', () => {
    const file = join(dir, 'audit.log');
    const small = { segmentMaxBytes: 6000, keepTailLines: 5, ...QUIET };
    const a = new FileAuditLog(file, small);
    const b = new FileAuditLog(file, small);
    for (let i = 0; i < 120; i++) {
      (i % 3 === 0 ? b : a).write({ event: 'tick', n: i, pad: 'x'.repeat(100) });
    }
    const result = verifyAuditFiles(file);
    expect(result.ok, JSON.stringify(result)).toBe(true);
  });

  it('a log whose last line is not an audit entry any more is refused loudly, not chained after a guess', () => {
    const file = join(dir, 'audit.log');
    const a = new FileAuditLog(file, QUIET);
    a.write({ event: 'tick' });
    new FileAuditLog(file, QUIET).write({ event: 'tick' });
    // A foreign line appended behind a's back.
    appendFileSync(file, 'not an audit line\n');
    expect(() => a.write({ event: 'tick' })).toThrow(/audit\.log.*(changed|broken)/s);
  });
});
