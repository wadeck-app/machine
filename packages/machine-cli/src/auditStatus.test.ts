import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { archiveName } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { auditLayout } from './auditStore.js';
import { FileAuditLog } from './stores.js';
import { cli, provision } from './testing.js';

// The audit log line of `machine status` (audit-rotation.md section 5): size, archives, and a loud warning with the exact fix.

let root: string;
let a: string;
let b: string;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-audit-status-'));
  a = join(root, 'a');
  b = join(root, 'b');
  await provision(root, a, b, [{ shell: 'sh', command: 'ls' }]);
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

// The healthy line is a fact of the log (`--verbose` shows it as `[detail] status: ...`), a warning stays on the screen (indented).
const auditLines = (text: string): string[] => text.split('\n').map((l) => l.replace(/^\[detail\] status: /, '').replace(/^ {2}(?=\[warn\])/, '')).filter((l) => /audit/i.test(l) && /^(audit log|\[warn\] audit)/.test(l));

describe('machine status: the audit log line', () => {
  it('shows one line with the active size and the archives of a rotated log, and no warning', async () => {
    const log = new FileAuditLog(join(a, 'audit.log'), { segmentMaxBytes: 6000, keepTailLines: 5, onNotice: () => undefined });
    for (let i = 0; i < 40; i++) log.write({ event: 'tick', n: i, pad: 'x'.repeat(100) });
    const r = await cli(a, ['status', '--verbose']);
    expect(r.code, r.err).toBe(0);
    const lines = auditLines(r.err + r.out);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^audit log: active \d+(\.\d+)? KiB, \d+ archived segments? \(\d+(\.\d+)? (KiB|MiB) total\)$/);
    expect(r.out + r.err).not.toMatch(/\[warn\] audit/);
  });

  it('says so, in one line, when there is no audit log yet', async () => {
    rmSync(join(a, 'audit.log'), { force: true });
    const r = await cli(a, ['status', '--verbose']);
    expect(r.code, r.err).toBe(0);
    expect(auditLines(r.err)).toEqual(['audit log: none yet (it is created by the first request the daemon handles)']);
  });

  it('warns with the exact prune command above 20 archived segments (two lines in all)', async () => {
    const layout = auditLayout(join(a, 'audit.log'));
    mkdirSync(layout.archiveDir, { recursive: true });
    for (let i = 0; i < 21; i++) writeFileSync(join(layout.archiveDir, archiveName(i * 10, i * 10 + 9)), 'x'.repeat(1000));
    const r = await cli(a, ['status', '--verbose']);
    expect(r.code, r.err).toBe(0);
    const lines = auditLines(r.err + r.out);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^audit log: .*21 archived segments/);
    expect(lines[1]).toMatch(/^\[warn\] audit archive holds 21 segments .*machine audit prune --keep 20/);
  });

  it('warns with the exact migrate command when audit.log is above 4 MiB and was never cut into segments', async () => {
    writeFileSync(join(a, 'audit.log'), 'x'.repeat(5 * 1024 * 1024));
    const r = await cli(a, ['status', '--verbose']);
    expect(r.code, r.err).toBe(0);
    const lines = auditLines(r.err + r.out);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^audit log: active 5\.0 MiB, 0 archived segments/);
    expect(lines[1]).toMatch(/^\[warn\] audit log is 5\.0 MiB, above 4\.0 MiB and not cut into segments: .*`machine audit migrate`/);
  });

  it('puts the same facts in --json under auditLog', async () => {
    writeFileSync(join(a, 'audit.log'), 'x'.repeat(5 * 1024 * 1024));
    const r = await cli(a, ['status', '--json']);
    expect(r.code, r.err).toBe(0);
    const doc = JSON.parse(r.out) as { auditLog: { activeBytes: number; archives: number; archiveBytes: number; warnings: string[] } };
    expect(doc.auditLog).toMatchObject({ activeBytes: 5 * 1024 * 1024, archives: 0, archiveBytes: 0 });
    expect(doc.auditLog.warnings).toHaveLength(1);
  });
});
