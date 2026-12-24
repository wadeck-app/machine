import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cli, provision } from './testing.js';

// MACH-248: without --shell, the shell of a call comes from the TARGET (the entries signed for it, recorded here), not from the platform of this machine.
// OTHER is the shell of the OTHER family than the one of the machine that runs this test: the "assumed" shell is never the right one, on any host.

const OTHER = process.platform === 'win32' ? 'sh' : 'cmd';
const ASSUMED = process.platform === 'win32' ? 'cmd' : 'sh';
const COMMAND = 'task list -p ab6b11a2';

let root: string;
let a: string;
let b: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'machine-call-shell-'));
  a = join(root, 'a');
  b = join(root, 'b');
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('--explain-pattern <machine> without --shell', () => {
  it('the only entry matching the command is for the other family: its shell is used, not the platform of this machine', async () => {
    await provision(root, a, b, [{ shell: OTHER, command: COMMAND }]);
    const r = await cli(a, ['run', 'laptop', '--explain-pattern', COMMAND]);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain(`shell:    ${OTHER} (the entry signed for laptop that matches this command is signed for ${OTHER}; --shell overrides)`);
    expect(r.out).toContain(`machine admin allow laptop --shell ${OTHER} -- `);
    expect(r.out).not.toContain(`shell:    ${ASSUMED}`);
  });

  it('--json says where the shell came from', async () => {
    await provision(root, a, b, [{ shell: OTHER, command: COMMAND }]);
    const r = await cli(a, ['run', 'laptop', '--explain-pattern', COMMAND, '--json']);
    expect(JSON.parse(r.out)).toMatchObject({ shell: OTHER, shellSource: 'entry' });
  });

  it('several shells match: exit with the cause and the exact fix, nothing assumed', async () => {
    await provision(root, a, b, [{ shell: 'sh', command: COMMAND }, { shell: 'bash', command: COMMAND }]);
    const r = await cli(a, ['run', 'laptop', '--explain-pattern', COMMAND]);
    expect(r.code).not.toBe(0);
    expect(r.out).toBe('');
    expect(r.err).toContain(`allowed for laptop under several shells (bash, sh)`);
    expect(r.err).toContain(`machine run laptop --shell bash -- ${JSON.stringify(COMMAND)}`);
  });

  it('--shell still wins over the entries', async () => {
    await provision(root, a, b, [{ shell: OTHER, command: COMMAND }]);
    const r = await cli(a, ['run', 'laptop', '--explain-pattern', COMMAND, '--shell', ASSUMED]);
    expect(r.out).toContain(`shell:    ${ASSUMED} (--shell)`);
  });

  it('the default set for the peer still wins over the entries', async () => {
    await provision(root, a, b, [{ shell: OTHER, command: COMMAND }]);
    await cli(a, ['peer', 'connect', 'laptop', '--shell', 'bash']);
    const r = await cli(a, ['run', 'laptop', '--explain-pattern', COMMAND]);
    expect(r.out).toContain('shell:    bash (default of laptop');
  });
});
