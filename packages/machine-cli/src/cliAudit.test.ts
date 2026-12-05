import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli } from './cli.js';
import { auditLayout, listArchives } from './auditStore.js';
import { FileAuditLog } from './stores.js';

// `machine audit verify | prune | migrate` (audit-rotation.md sections 6, 7, 8).

let dir: string;
const file = (): string => join(dir, 'audit.log');
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-cli-audit-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const SMALL = { segmentMaxBytes: 6000, keepTailLines: 5, onNotice: () => undefined };
function rotatedLog(count = 120): void {
  const log = new FileAuditLog(file(), SMALL);
  for (let i = 0; i < count; i++) log.write({ event: 'tick', ts: new Date(1_700_000_000_000 + i * 1000).toISOString(), n: i, pad: 'x'.repeat(100) });
}

async function run(args: string[], ask?: (label: string) => Promise<string>): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await runCli(['--config-dir', dir, ...args], { stdout: (t) => (out += t), stderr: (t) => (err += t), ...(ask !== undefined ? { ask } : {}) });
  return { code, out, err };
}

describe('machine audit verify', () => {
  it('prints one line per segment and exits 0 on a clean log', async () => {
    rotatedLog();
    const r = await run(['audit', 'verify']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/\[ok\] audit\.0000000000-\d{10}\.log: \d+ entries, chain ok/);
    expect(r.out).toMatch(/\[ok\] audit\.log: \d+ entries, chain ok/);
    expect(r.out).toMatch(/\[ok\] audit log verified/);
    expect(r.out).toMatch(/\[warn\] .*T-27/);
  });

  it('exits 1 naming the file and the entry of an edited archive, and prints JSON with --json', async () => {
    rotatedLog();
    const first = listArchives(auditLayout(file())).archives[0];
    writeFileSync(first?.path as string, readFileSync(first?.path as string, 'utf8').replace('"n":3,', '"n":4,'));
    const r = await run(['audit', 'verify']);
    expect(r.code).toBe(1);
    expect(r.out).toContain(`[fail] ${first?.name}`);
    expect(r.out).toMatch(/entry #4 was modified/);
    const j = await run(['audit', 'verify', '--json']);
    expect(j.code).toBe(1);
    expect((JSON.parse(j.out) as { ok: boolean }).ok).toBe(false);
  });

  it('checks the active file alone with --active and one archive with --segment', async () => {
    rotatedLog();
    const arch = listArchives(auditLayout(file())).archives;
    expect((await run(['audit', 'verify', '--active'])).out).not.toMatch(/audit\.0000/);
    const one = await run(['audit', 'verify', '--segment', String(arch[1]?.firstSeq)]);
    expect(one.code).toBe(0);
    expect(one.out).toContain(arch[1]?.name);
    expect(one.out).not.toContain(arch[0]?.name);
    expect((await run(['audit', 'verify', '--segment', '999999'])).code).toBe(1);
  });

  it('says there is no log instead of passing', async () => {
    const r = await run(['audit', 'verify']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/there is no audit log/);
  });

  it('refuses a bad usage with exit 2', async () => {
    expect((await run(['audit'])).code).toBe(2);
    expect((await run(['audit', 'nope'])).code).toBe(2);
    expect((await run(['audit', 'verify', '--keep', '2'])).code).toBe(2);
    expect((await run(['audit', 'verify', '--active', '--segment', '0'])).code).toBe(2);
  });
});

describe('machine audit prune', () => {
  it('needs --keep, with no default', async () => {
    rotatedLog();
    const r = await run(['audit', 'prune', '--yes']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/needs --keep <n>/);
    expect((await run(['audit', 'prune', '--keep', '0', '--yes'])).code).toBe(2);
    expect((await run(['audit', 'prune', '--keep', 'abc', '--yes'])).code).toBe(2);
  });

  it('--dry-run lists and changes nothing', async () => {
    rotatedLog();
    const before = listArchives(auditLayout(file())).archives.length;
    const r = await run(['audit', 'prune', '--keep', '2', '--dry-run']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/will delete \d+ archived segment/);
    expect(listArchives(auditLayout(file())).archives.length).toBe(before);
  });

  it('asks y/N: an answer other than yes deletes nothing', async () => {
    rotatedLog();
    const before = listArchives(auditLayout(file())).archives.length;
    const r = await run(['audit', 'prune', '--keep', '2'], async () => 'n');
    expect(r.code).toBe(1);
    expect(listArchives(auditLayout(file())).archives.length).toBe(before);
    expect(readFileSync(file(), 'utf8')).not.toContain('audit-pruned');
  });

  it('chains an audit-pruned entry, deletes the oldest archives and leaves a log that verifies without a head-missing warning', async () => {
    rotatedLog();
    const before = listArchives(auditLayout(file())).archives;
    expect(before.length).toBeGreaterThan(3);
    const r = await run(['audit', 'prune', '--keep', '2', '--yes']);
    expect(r.code).toBe(0);
    const after = listArchives(auditLayout(file())).archives;
    expect(after.map((a) => a.name)).toEqual(before.slice(-2).map((a) => a.name));
    expect(readFileSync(file(), 'utf8')).toContain('audit-pruned');
    expect(existsSync(`${before[0]?.path as string}.meta.json`)).toBe(false);
    const v = await run(['audit', 'verify']);
    expect(v.code).toBe(0);
    expect(v.out).not.toMatch(/no audit-pruned entry says why/);
    // The daemon (or any writer) still opens the pruned log.
    expect(() => new FileAuditLog(file(), SMALL)).not.toThrow();
  });

  it('refuses while the daemon runs: it keeps the chain head in memory', async () => {
    rotatedLog();
    writeFileSync(join(dir, 'daemon.port.json'), JSON.stringify({ pid: process.pid, port: 1, peerPort: 2 }));
    const r = await run(['audit', 'prune', '--keep', '2', '--yes']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/daemon of this machine is running.*machine stop/s);
  });
});

describe('machine audit migrate', () => {
  it('says nothing to migrate for a small log', async () => {
    rotatedLog(3);
    const r = await run(['audit', 'migrate']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/nothing to migrate/);
  });

  function bigLog(): string {
    const log = new FileAuditLog(file(), { segmentMaxBytes: 1_000_000_000 });
    for (let i = 0; i < 2300; i++) log.write({ event: 'tick', n: i, pad: 'y'.repeat(2000) });
    return readFileSync(file(), 'utf8');
  }

  it('--dry-run prints the plan and writes nothing; the real run migrates', async () => {
    const original = bigLog();
    const dry = await run(['audit', 'migrate', '--dry-run']);
    expect(dry.code).toBe(0);
    expect(dry.out).toMatch(/would cut .* into \d+ segment/);
    expect(readFileSync(file(), 'utf8')).toBe(original);
    expect(existsSync(join(dir, 'audit-archive'))).toBe(false);
    const real = await run(['audit', 'migrate']);
    expect(real.code).toBe(0);
    expect(listArchives(auditLayout(file())).archives.length).toBeGreaterThan(0);
    const v = await run(['audit', 'verify']);
    expect(v.code).toBe(0);
    expect((await run(['audit', 'migrate'])).out).toMatch(/already in segments/);
  });
});
