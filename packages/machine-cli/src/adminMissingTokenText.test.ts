import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CliLog } from './cliLog.js';
import { cliRaw, provision } from './testing.js';

// `machine admin` and `machine admin approve` on a machine with no admin relay token and no daemon: [fail] cause, ONE Fix line, Details. Files only: no relay, no daemon, no terminal.

let root: string;
let a: string;
let logPath: string;
let log: CliLog;
const details: string[] = [];
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-notoken-'));
  a = join(root, 'a');
  const b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
  await provision(root, a, b, []);
  details.length = 0;
  logPath = join(root, 'logs', 'fake.ndjson');
  log = { output: () => undefined, detail: (t) => void details.push(t), path: logPath, finish: () => undefined };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('no admin relay token', () => {
  it.each([[['admin']], [['admin', 'approve']]])('%j: three lines, exit 1, the long explanation in the log', async (args) => {
    const r = await cliRaw(a, args, undefined, { log });
    expect(r.code).toBe(1);
    expect(r.out).toBe('');
    // `admin approve` also records the failure in the audit log and says so on a line of its own (adminFailureCli).
    const lines = r.err.split(/\r?\n/).filter((l) => l !== '' && !l.startsWith('[info] this failure was recorded'));
    expect(lines, r.err).toHaveLength(3);
    expect(lines[0]).toBe('[fail] no admin relay token on this machine');
    expect(lines[1]).toBe('Fix: run `machine admin login --relay <relay-host>` and confirm the request in the relay console; without a relay, start the daemon (`machine startup enable`) and run `machine admin invite`');
    expect(lines[2]).toBe(`Details: ${logPath}`);
    const why = details.join('\n');
    expect(why).toContain('does not exist');
    expect(why).toContain('limited to machine rights');
  });
});
