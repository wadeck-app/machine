import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli } from './cli.js';
import { cli, provision } from './testing.js';

// Git Bash rewrote "/Users/x" into "C:/Program Files/Git/Users/x": `run` warns, `admin allow` refuses before anything is read or signed.
const REWRITTEN = 'C:/Program Files/Git/Users/wadeck/x.txt';

describe('MSYS path rewrite in the CLI', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'machine-msys-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  // The flag after "--" would be part of the command: tests give flags before it, like a user.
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

  it('admin allow goes on (here: to the next error) with --allow-msys-paths', async () => {
    const r = await run('admin', 'allow', 'mac', '--allow-msys-paths', '--', 'cat', REWRITTEN);
    expect(r.err).toContain('[warn]');
    expect(r.err).not.toContain('Nothing was signed');
  });

  it('the refusal names the flag and no environment variable', async () => {
    const r = await run('admin', 'allow', 'mac', '--', 'cat', REWRITTEN);
    expect(r.err).toContain('--allow-msys-paths');
    expect(r.err).not.toContain('MACHINE_ALLOW_MSYS_PATHS');
  });

  it('the old environment variable no longer acknowledges anything', async () => {
    process.env.MACHINE_ALLOW_MSYS_PATHS = '1';
    try {
      const r = await run('admin', 'allow', 'mac', '--', 'cat', REWRITTEN);
      expect(r.err).toContain('Nothing was signed');
    } finally {
      delete process.env.MACHINE_ALLOW_MSYS_PATHS;
    }
  });

  it.each([
    [['admin', 'block', 'mac'], 'MSYS_NO_PATHCONV=1 machine admin block mac -- cat /Users/wadeck/x.txt'],
    [['policy', 'allow'], 'MSYS_NO_PATHCONV=1 machine policy allow -- cat /Users/wadeck/x.txt'],
    [['policy', 'block'], 'MSYS_NO_PATHCONV=1 machine policy block -- cat /Users/wadeck/x.txt'],
  ])('%j refuses before reading or signing anything, and goes on with the flag', async (verb, fix) => {
    const refused = await run(...verb, '--', 'cat', REWRITTEN);
    expect(refused.code).not.toBe(0);
    expect(refused.err).toContain('Nothing was signed');
    expect(refused.err).toContain(fix);
    const acknowledged = await run(...verb, '--allow-msys-paths', '--', 'cat', REWRITTEN);
    expect(acknowledged.err).toContain('[warn]');
    expect(acknowledged.err).not.toContain('Nothing was signed');
  });

  it('batch-allow refuses a manifest entry that holds the rewritten path (check and send), nothing is sent', async () => {
    const file = join(dir, 'm.json');
    writeFileSync(file, JSON.stringify({ v: 1, name: 'set', tool: 't 1', entries: [{ id: 'x', text: `cat ${REWRITTEN}`, shell: 'sh' }] }));
    const r = await run('batch-allow', 'mac', '--manifest', file, '--check', '--shell', 'sh', '--');
    expect(r.code).not.toBe(0);
    expect(r.err).toContain('Nothing was sent');
    expect(r.err).toContain('/Users/wadeck/x.txt');
    const ok = await run('batch-allow', 'mac', '--manifest', file, '--check', '--allow-msys-paths', '--shell', 'sh', '--');
    expect(ok.err).toContain('[warn]');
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

// The send path resolves the peer first (a real pair of machines), then refuses before connecting: nothing travels.
describe('MSYS path rewrite in batch-allow, send', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'machine-msys-send-'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('refuses the manifest before connecting, and sends (here: fails to connect) with the flag', async () => {
    const a = join(root, 'a');
    await provision(root, a, join(root, 'b'), []);
    const file = join(root, 'm.json');
    writeFileSync(file, JSON.stringify({ v: 1, name: 'set', tool: 't 1', entries: [{ id: 'x', text: `cat ${REWRITTEN}`, shell: 'sh' }] }));
    const args = ['batch-allow', 'laptop', '--manifest', file, '--address', '127.0.0.1:1', '--no-wake', '--shell', 'sh'];
    const refused = await cli(a, args, undefined, { allowLoopbackPeers: true });
    expect(refused.code).not.toBe(0);
    expect(refused.err).toContain('Nothing was sent');
    expect(refused.err).toContain('entry 1 (x)');
    const acknowledged = await cli(a, [...args, '--allow-msys-paths'], undefined, { allowLoopbackPeers: true });
    expect(acknowledged.err).toContain('[warn]');
    expect(acknowledged.err).not.toContain('add --allow-msys-paths');
    expect(acknowledged.err).toContain('cannot reach');
  });
});
