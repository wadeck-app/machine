import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cli, cliRaw, provision } from './testing.js';

// `machine run` when no address of the peer answers (B5): `[fail] cause`, `Fix:`, `Details:` on stderr; the --json document and the exit code 255 are the ones they always were.
// The connection is simulated (io.wake.simulateFailure): no socket is opened.

let root: string;
let a: string;
let b: string;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-runconnect-'));
  a = join(root, 'a');
  b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
  await provision(root, a, b, []);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const down = { allowLoopbackPeers: true, wake: { simulateFailure: () => 'timeout' as const } };
const run = (extra: string[] = []) => cliRaw(a, ['run', 'laptop', ...extra, '--', 'hostname'], undefined, down as never);

describe('machine run: no address answers', () => {
  it('an address given with --address (one refused attempt): the cause on one line, the Fix, the log', async () => {
    const r = await run(['--address', '127.0.0.1:1']);
    expect(r.code).toBe(255);
    expect(r.out).toBe('');
    expect(r.err).toMatch(/^\[fail\] cannot reach 127\.0\.0\.1:1: simulated timeout \(tests only\)\nFix: check that the peer is on, on this network, and that the address is right\nDetails: .+\n$/);
    expect(r.err.split('\n').length - 1).toBe(3);
  });

  it('a pinned address: the Fix names the command that shows the pinned addresses', async () => {
    await cli(a, ['peer', 'connect', 'laptop', '--address', '127.0.0.1:1']);
    const r = await run();
    expect(r.code).toBe(255);
    expect(r.err).toMatch(/^\[fail\] cannot connect to "laptop" at its pinned address 127\.0\.0\.1:1 \(no answer\)\nFix: check the pinned addresses: machine peer connect laptop --show\nDetails: .+\n$/);
  });

  it('--json: stdout is one document that still carries the whole old message, the exit code is the same', async () => {
    const r = await run(['--address', '127.0.0.1:1', '--json']);
    expect(r.code).toBe(255);
    expect(JSON.parse(r.out)).toBeTypeOf('object');
    expect(JSON.parse(r.out)).toMatchObject({ type: 'error', code: 'unreachable', message: 'cannot reach 127.0.0.1:1: simulated timeout (tests only)' });
  });
});
