import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cli, provision } from './testing.js';

// `machine policy allow --actor` (MACH-331), mode local.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const LOCAL_PASS = 'local passphrase for the laptop';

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

describe('machine policy allow --actor', () => {
  it('warns while the actor is not defined, with the command that defines it, and not afterwards', async () => {
    const early = await run(['policy', 'allow', '--actor', 'task', '--shell', SHELL, '--', 'task close T-1']);
    expect(early.code, early.err).toBe(0);
    expect(early.err).toContain('machine actor set task -- <program> [args]');
    expect((await run(['actor', 'set', 'task', '--', 'node', 'actor.js'])).code).toBe(0);
    const later = await run(['policy', 'allow', '--actor', 'task', '--shell', SHELL, '--', 'task close T-2']);
    expect(later.err).not.toContain('machine actor set');
    expect((await run(['policy', 'allow', '--list'])).out).toContain('[message to actor "task", not run in a shell]');
  });

  it('--actor with --remove is refused', async () => {
    const r = await run(['policy', 'allow', '--actor', 'task', '--remove', '--', 'x']);
    expect(r.code).toBe(2);
  });
});
