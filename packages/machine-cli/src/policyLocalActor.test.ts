import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadNetwork } from './network.js';
import { cli, provision } from './testing.js';

// `machine policy actor` and `machine policy allow --actor` (MACH-331), mode local.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const LOCAL_PASS = 'local passphrase for the laptop';
const nowSeconds = () => Math.floor(Date.now() / 1000);

let root: string;
let b: string;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-policy-actor-'));
  const a = join(root, 'a');
  b = join(root, 'b');
  await provision(root, a, b, [{ shell: SHELL, command: 'echo admin entry' }]);
  const enabled = await cli(b, ['policy', 'local', 'enable'], async () => LOCAL_PASS, { ask: async (l) => (l.includes('Hint') ? '' : 'y') });
  if (enabled.code !== 0) {
    throw new Error(enabled.err);
  }
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const run = (args: string[]) => cli(b, args, async () => LOCAL_PASS, { ask: async () => 'y' });

describe('machine policy actor', () => {
  it('defines an actor, allows a message to it and lists both', async () => {
    const early = await run(['policy', 'allow', '--actor', 'task', '--shell', SHELL, '--', 'task close T-1']);
    expect(early.code, early.err).toBe(0);
    expect(early.err).toContain('machine policy actor set task -- <program> [args]');
    const set = await run(['policy', 'actor', 'set', 'task', '--', 'node', 'actor.js']);
    expect(set.code, set.err).toBe(0);
    expect(set.out).toContain('starts: ["node","actor.js"]');
    expect(loadNetwork(b, nowSeconds()).policy?.actors).toEqual([{ name: 'task', command: ['node', 'actor.js'] }]);
    const listed = await run(['policy', 'allow', '--list']);
    expect(listed.out).toContain('[message to actor "task", not run in a shell]');
    expect(listed.out).toContain('task  starts ["node","actor.js"]');
    const removed = await run(['policy', 'actor', 'rm', 'task']);
    expect(removed.code, removed.err).toBe(0);
    expect(loadNetwork(b, nowSeconds()).policy?.actors).toBeUndefined();
  });

  it('removing an unknown actor fails with the list command', async () => {
    const r = await run(['policy', 'actor', 'rm', 'nobody']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('machine policy actor list');
  });

  it('--actor with --remove is refused', async () => {
    const r = await run(['policy', 'allow', '--actor', 'task', '--remove', '--', 'x']);
    expect(r.code).toBe(2);
  });
});
