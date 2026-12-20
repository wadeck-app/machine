import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadNetwork } from './network.js';
import { cli, provision } from './testing.js';

// `machine policy cmd-alias` (command-aliases.md section 7): the same approval as the admin form, for a machine that manages its own list (mode local).

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const LOCAL_PASS = 'local passphrase for the laptop';
const yes = async () => 'y';
const nowSeconds = () => Math.floor(Date.now() / 1000);

let root: string;
let b: string;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-policy-cmdalias-'));
  const a = join(root, 'a');
  b = join(root, 'b');
  await provision(root, a, b, [{ shell: SHELL, command: 'echo admin entry' }]);
  const enabled = await cli(b, ['policy', 'local', 'enable'], async () => LOCAL_PASS, { ask: async (l) => (l.includes('Hint') ? '' : 'y') });
  if (enabled.code !== 0) throw new Error(enabled.err);
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const alias = (args: string[], ask: (l: string) => Promise<string> = yes) => cli(b, ['policy', 'cmd-alias', ...args], async () => LOCAL_PASS, { ask });

describe('machine policy cmd-alias', () => {
  it('defines, uses, changes (widens, every use shown) and lists, all signed with the local key', async () => {
    const set = await alias(['set', 'say', 'echo hello']);
    expect(set.code, set.err).toBe(0);
    expect(set.out).toContain('Command alias <@say> on "laptop": new');
    expect(loadNetwork(b, nowSeconds()).policy?.aliases).toEqual([{ name: 'say', text: 'echo hello' }]);
    const allow = await cli(b, ['policy', 'allow', '--shell', SHELL, '--', '<@say> world'], async () => LOCAL_PASS, { ask: yes });
    expect(allow.code, allow.err).toBe(0);
    expect(allow.out).toContain('expands to: echo hello world');
    const change = await alias(['set', 'say', 'echo OTHER']);
    expect(change.code, change.err).toBe(0);
    expect(change.out).toContain('CHANGED');
    expect(change.out).toContain('was: echo hello world');
    expect(change.out).toContain('now: echo OTHER world');
    expect(change.out).toContain('widens: yes');
    const list = await cli(b, ['policy', 'cmd-alias', 'list']);
    expect(list.out).toContain('<@say> = echo OTHER  (used by 1 entry)');
    const listed = await cli(b, ['policy', 'allow', '--list']);
    expect(listed.out).toContain('expands to: echo OTHER world');
  });

  it('refuses to remove a used alias with the exact policy commands, and removes an unused one', async () => {
    expect((await alias(['set', 'say', 'echo hello'])).code).toBe(0);
    expect((await cli(b, ['policy', 'allow', '--shell', SHELL, '--', '<@say> world'], async () => LOCAL_PASS, { ask: yes })).code).toBe(0);
    const refused = await alias(['rm', 'say']);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('machine policy allow --remove --index');
    expect(refused.err).toMatch(/Nothing was signed/);
    expect((await cli(b, ['policy', 'allow', '--remove', '--index', '1'], async () => LOCAL_PASS, { ask: yes })).code).toBe(0);
    const removed = await alias(['rm', 'say']);
    expect(removed.code, removed.err).toBe(0);
    expect(loadNetwork(b, nowSeconds()).policy?.aliases).toBeUndefined();
  });

  it('several text arguments are refused with the fix', async () => {
    const r = await alias(['set', 'say', 'echo', 'hello']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/ONE quoted argument/);
  });

  it('a machine managed by the admin is told where to define it', async () => {
    const other = mkdtempSync(join(tmpdir(), 'machine-policy-cmdalias2-'));
    const b2 = join(other, 'b');
    await provision(other, join(other, 'a'), b2, [{ shell: SHELL, command: 'echo x' }]);
    const r = await cli(b2, ['policy', 'cmd-alias', 'set', 'say', 'echo hi'], async () => LOCAL_PASS, { ask: yes });
    expect(r.code).toBe(1);
    expect(r.err).toContain('machine admin cmd-alias set');
    rmSync(other, { recursive: true, force: true });
  });
});

describe('help', () => {
  it('machine admin cmd-alias --help and machine policy cmd-alias --help exist and machine admin alias --help points to them', async () => {
    const admin = await cli(b, ['admin', 'cmd-alias', '--help']);
    expect(admin.out).toContain('COMMAND aliases');
    expect(admin.out).toContain('<@name>');
    const local = await cli(b, ['policy', 'cmd-alias', '--help']);
    expect(local.out).toContain('COMMAND aliases of THIS machine');
    const network = await cli(b, ['admin', 'alias', '--help']);
    expect(network.out).toContain('machine admin cmd-alias');
  });
});
