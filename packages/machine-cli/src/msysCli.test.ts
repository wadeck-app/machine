import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli } from './cli.js';
import { MSYS_ACK_ENV } from './msysGuard.js';

// Git Bash rewrote "/Users/x" into "C:/Program Files/Git/Users/x": `run` warns, `admin allow` refuses before anything is read or signed.
const REWRITTEN = 'C:/Program Files/Git/Users/wadeck/x.txt';

describe('MSYS path rewrite in the CLI', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'machine-msys-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    delete process.env[MSYS_ACK_ENV];
  });
  async function run(...args: string[]) {
    let out = '';
    let err = '';
    const split = args.indexOf('--');
    const argv = [...args.slice(0, split), '--config-dir', dir, ...args.slice(split)];
    const code = await runCli(argv, { stdout: (t) => (out += t), stderr: (t) => (err += t) }, {});
    return { code, out, err };
  }

  it('admin allow refuses with the cause, the fix and the real value', async () => {
    const r = await run('admin', 'allow', 'mac', '--', 'cat', REWRITTEN);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain('Nothing was signed');
    expect(r.err).toContain('MSYS_NO_PATHCONV=1 machine admin allow mac -- cat /Users/wadeck/x.txt');
  });

  it('admin allow goes on (here: to the next error) when acknowledged', async () => {
    process.env[MSYS_ACK_ENV] = '1';
    const r = await run('admin', 'allow', 'mac', '--', 'cat', REWRITTEN);
    expect(r.err).toContain('[warn]');
    expect(r.err).not.toContain('Nothing was signed');
  });

  it('run warns and still tries to run', async () => {
    const r = await run('run', 'mac', '--address', '127.0.0.1:1', '--', `cat ${REWRITTEN}`);
    expect(r.err).toContain('[warn] Git Bash on Windows rewrote');
    expect(r.err).toContain('MSYS_NO_PATHCONV=1 machine run mac -- cat /Users/wadeck/x.txt');
    expect(r.err).toMatch(/machine init/);
  });

  it('run warns before the quoting refusal that the split words trigger', async () => {
    const r = await run('run', 'mac', '--address', '127.0.0.1:1', '--', 'cat', REWRITTEN);
    expect(r.err).toContain('[warn] Git Bash on Windows rewrote');
  });
});
