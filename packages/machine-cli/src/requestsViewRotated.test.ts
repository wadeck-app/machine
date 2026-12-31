import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli } from './cli.js';
import { initMachine } from './identity.js';
import { requestsAnswer, type RequestsView } from './requestsView.js';
import { FileAuditLog } from './stores.js';
import { listArchives, auditLayout } from './auditStore.js';

// The Requests view over a rotated audit log (audit-rotation.md ROT-9): the chain is verified from the first segment READ, the window is 30 days.

const PEER = '11111111-1111-4111-8111-111111111111';
const NOW = Math.floor(Date.UTC(2026, 10, 20, 12, 0, 0) / 1000);
const DAY = 86_400;
const iso = (offset: number) => new Date((NOW + offset) * 1000).toISOString();

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-requests-rot-'));
  initMachine(dir, 'target');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** 90 refusals of the same command, one per day, the oldest 90 days ago, in a log cut into small segments. */
function rotatedLog(): void {
  const log = new FileAuditLog(join(dir, 'audit.log'), { segmentMaxBytes: 6000, keepTailLines: 5, onNotice: () => undefined });
  for (let i = 0; i < 90; i++) log.write({ ts: iso(-(90 - i) * DAY), event: 'refused', source: PEER, reason: 'not-listed', id: `i${i}`, shell: 'sh', command: 'ls', pad: 'x'.repeat(80) });
}

function view(query = {}): RequestsView {
  const answer = requestsAnswer(dir, query, NOW);
  if (!answer.initialized || !answer.ok) {
    throw new Error(`unexpected answer: ${JSON.stringify(answer)}`);
  }
  return answer;
}

describe('requestsAnswer over a rotated log', () => {
  it('verifies the segments it read, reads only the 30 day window and says what it left out', () => {
    rotatedLog();
    const total = listArchives(auditLayout(join(dir, 'audit.log'))).archives.length + 1;
    expect(total).toBeGreaterThan(3);
    const v = view();
    expect(v.summary.chain.ok).toBe(true);
    expect(v.coverage).toBeDefined();
    expect(v.coverage?.segmentsTotal).toBe(total);
    expect(v.coverage?.segmentsRead).toBeLessThan(total);
    expect(v.coverage?.segmentsRead).toBeGreaterThanOrEqual(1);
    const count = v.summary.pending[0]?.count ?? 0;
    expect(count).toBeGreaterThanOrEqual(30);
    expect(count).toBeLessThan(90);
  });

  it('allSegments reads every retained segment', () => {
    rotatedLog();
    const v = view({ allSegments: true });
    expect(v.summary.chain.ok).toBe(true);
    expect(v.summary.pending[0]?.count).toBe(90);
    expect(v.coverage?.segmentsRead).toBe(v.coverage?.segmentsTotal);
  });

  it('a log that never rotated has no coverage note', () => {
    const log = new FileAuditLog(join(dir, 'audit.log'));
    log.write({ ts: iso(-10), event: 'refused', source: PEER, reason: 'not-listed', id: 'a', shell: 'sh', command: 'ls' });
    const v = view();
    expect(v.coverage).toBeUndefined();
    expect(v.summary.chain).toEqual({ ok: true, entries: 1 });
  });

  it('an edited line inside the window is a broken chain, as before', () => {
    rotatedLog();
    const arch = listArchives(auditLayout(join(dir, 'audit.log'))).archives;
    const newest = arch[arch.length - 1];
    // Edit the newest archive: it is inside the window.
    writeFileSync(newest?.path as string, readFileSync(newest?.path as string, 'utf8').replace(/"command":"ls"/, '"command":"EVIL"'));
    expect(view().summary.chain.ok).toBe(false);
  });
});

describe('machine requests over a rotated log', () => {
  async function run(args: string[]): Promise<{ code: number; out: string; err: string }> {
    let out = '';
    let err = '';
    const code = await runCli(['--config-dir', dir, ...args], { stdout: (t) => (out += t), stderr: (t) => (err += t) });
    return { code, out, err };
  }

  it('says on stderr which part of the log the view covers, and --all-segments reads it all', async () => {
    rotatedLog();
    const r = await run(['requests', '--json']);
    expect(r.code).toBe(0);
    expect(r.err).toMatch(/\[info\] the audit log is cut into \d+ segments: this view covers the last 30 days \(\d+ of \d+ segments\); older refusals: machine requests --all-segments/);
    // The refusals of this log are old: `--include-old` lists them (decision 212).
    const all = await run(['requests', '--all-segments', '--include-old', '--json']);
    expect(all.code).toBe(0);
    expect(all.err).not.toMatch(/\[info\] the audit log is cut/);
    expect((JSON.parse(all.out) as RequestsView).summary.pending[0]?.count).toBe(90);
  });

  it('--all-segments is refused outside machine requests', async () => {
    expect((await run(['status', '--all-segments'])).code).toBe(2);
  });
});
