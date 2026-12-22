import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { auditLayout, listArchives } from './auditStore.js';
import { runCli } from './cli.js';
import type { CliLog } from './cliLog.js';
import { FileAuditLog } from './stores.js';

// The words of `machine audit`: short, one line per fact, cause + Fix + Details on a failure. Files in a temp folder only: no daemon, no relay, no terminal.

let dir: string;
const file = (): string => join(dir, 'audit.log');
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-cli-audittext-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const SMALL = { segmentMaxBytes: 6000, keepTailLines: 5, onNotice: () => undefined };
function rotatedLog(count = 120): void {
  const log = new FileAuditLog(file(), SMALL);
  for (let i = 0; i < count; i++) log.write({ event: 'tick', ts: new Date(1_700_000_000_000 + i * 1000).toISOString(), n: i, pad: 'x'.repeat(100) });
}
const lines = (t: string): string[] => t.split(/\r?\n/).filter((l) => l !== '');

async function run(args: string[], ask?: (label: string) => Promise<string>) {
  let out = '';
  let err = '';
  const details: string[] = [];
  const logPath = join(dir, 'logs', 'fake.ndjson');
  const log: CliLog = { output: () => undefined, detail: (t) => void details.push(t), path: logPath, finish: () => undefined };
  const code = await runCli(['--config-dir', dir, ...args], { stdout: (t) => (out += t), stderr: (t) => (err += t), log, ...(ask !== undefined ? { ask } : {}) });
  return { code, out, err, details: details.join('\n'), logPath };
}

describe('machine audit verify', () => {
  it('a clean log: ONE line on stdout, however many segments; the segments go to the log', async () => {
    rotatedLog();
    const r = await run(['audit', 'verify']);
    expect(r.code).toBe(0);
    expect(lines(r.out)).toHaveLength(1);
    expect(r.out).toMatch(/^\[ok\] audit log verified: \d+ entries in \d+ segment\(s\)\n$/);
    expect(r.details).toMatch(/audit\.0000000000-\d{10}\.log: \d+ entries, chain ok/);
  });

  it('the warnings of the check are [warn] lines on stderr', async () => {
    rotatedLog();
    const r = await run(['audit', 'verify']);
    expect(r.err).toMatch(/^\[warn\] .*T-27/m);
    expect(r.out).not.toMatch(/\[warn\]/);
  });

  it('an edited archive: [fail] cause with the entry, Fix, Details; nothing on stdout; exit 1', async () => {
    rotatedLog();
    const first = listArchives(auditLayout(file())).archives[0];
    writeFileSync(first?.path as string, readFileSync(first?.path as string, 'utf8').replace('"n":3,', '"n":4,'));
    const r = await run(['audit', 'verify']);
    expect(r.code).toBe(1);
    expect(r.out).toBe('');
    expect(r.err).toContain(`[fail] audit log NOT verified: ${first?.name}:`);
    expect(r.err).toMatch(/entry #4 was modified/);
    expect(r.err).toMatch(/\nFix: keep a copy of .*audit-archive.* and .*audit\.log.* for the investigation\nDetails: /);
    expect(r.err).toContain(`Details: ${r.logPath}`);
  });
});

describe('machine audit prune', () => {
  it('--dry-run: one intro line, one line per archive (no dates), one closing line', async () => {
    rotatedLog();
    const r = await run(['audit', 'prune', '--keep', '2', '--dry-run']);
    expect(r.code).toBe(0);
    const l = lines(r.out);
    expect(l[0]).toMatch(/^will delete \d+ archived segment\(s\) \(\d+\.\d MiB\), keep the newest 2$/);
    expect(l.slice(1, -1).every((x) => /^  audit\.\d{10}-\d{10}\.log  #\d+\.\.#\d+  \d+ KiB$/.test(x))).toBe(true);
    expect(l.at(-1)).toBe('dry run: nothing was deleted');
    expect(r.err).toBe('');
  });

  it('the question is one line; a refusal says "nothing was deleted"', async () => {
    rotatedLog();
    const asked: string[] = [];
    const r = await run(['audit', 'prune', '--keep', '2'], async (label) => (asked.push(label), 'n'));
    expect(asked).toEqual(['Delete these segments (recorded in the log, cannot be undone)? [y/N] ']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/\[info\] nothing was deleted\n$/);
  });

  it('done: one [ok] line', async () => {
    rotatedLog();
    const r = await run(['audit', 'prune', '--keep', '2', '--yes']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^\[ok\] \d+ segment\(s\) deleted, 2 kept \(recorded in the log: `machine log --all`\)\n$/);
  });

  it('the daemon runs: [fail] cause, Fix, Details', async () => {
    rotatedLog();
    writeFileSync(join(dir, 'daemon.port.json'), JSON.stringify({ pid: process.pid, port: 1, peerPort: 2 }));
    const r = await run(['audit', 'prune', '--keep', '2', '--yes']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/^\[fail\] the daemon of this machine is running \(pid \d+\): prune would write the log behind its back\nFix: run `machine stop`, then the command again, then start the daemon\nDetails: /);
  });
});

describe('machine audit migrate', () => {
  function bigLog(): void {
    const log = new FileAuditLog(file(), { segmentMaxBytes: 1_000_000_000 });
    for (let i = 0; i < 2300; i++) log.write({ event: 'tick', n: i, pad: 'y'.repeat(2000) });
  }

  it('dry run: one line', async () => {
    bigLog();
    const r = await run(['audit', 'migrate', '--dry-run']);
    expect(r.out).toMatch(/^would cut audit\.log \(\d+ entries, \d+\.\d MiB\) into \d+ segment\(s\): nothing was written\n$/);
  });

  it('the real run says at once what it does, then one [ok] line', async () => {
    bigLog();
    const r = await run(['audit', 'migrate']);
    expect(r.code).toBe(0);
    expect(r.err).toMatch(/^\[info\] Migrating audit\.log \(\d+ entries, \d+\.\d MiB\)\.\.\.\n$/);
    expect(r.out).toMatch(/^\[ok\] migrated into \d+ segment\(s\)\n$/);
    expect(r.details).toMatch(/the newest \d+ entries stay in the active file; no line is rewritten/);
  });
});
