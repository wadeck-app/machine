import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SignedPolicy } from '@wadeck-app/machine-core';
import { policyRecordFile } from './adminAllow.js';
import { readMachine } from './identity.js';
import { loadNetwork } from './network.js';
import { cli, provision, acknowledgeSignedPolicies } from './testing.js';

// `machine admin cmd-alias` (command-aliases.md sections 5, 6, 7, 9 item 10): the definitions of the command aliases of ONE machine, shown with EVERY use before the
// passphrase, signed with the admin key. A is the admin machine "desktop", B is "laptop" (policy v1: `echo listed`).

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const yes = async () => 'y';
const no = async () => 'n';
const now = () => Math.floor(Date.now() / 1000);

let root: string;
let a: string;
let b: string;
let pass: string;
let counter = 0;

beforeEach(async () => {
  acknowledgeSignedPolicies(true);
  root = mkdtempSync(join(tmpdir(), 'machine-cmdalias-'));
  a = join(root, 'a');
  b = join(root, 'b');
  pass = await provision(root, a, b, [{ shell: SHELL, command: 'echo listed' }]);
  counter = 0;
});
afterEach(() => {
  acknowledgeSignedPolicies(false);
  rmSync(root, { recursive: true, force: true });
});

const out = (): string => join(root, `alias-${++counter}.json`);
const alias = (args: string[], ask: (label: string) => Promise<string> = yes, file: string | undefined = out()) =>
  cli(a, ['admin', 'cmd-alias', ...args, ...(file === undefined ? [] : ['--out', file])], async () => pass, { ask });
const allow = (command: string, extra: string[] = []) => cli(a, ['admin', 'allow', 'laptop', '--shell', SHELL, '--out', out(), ...extra, '--', command], async () => pass, { ask: yes });
const record = (): SignedPolicy => JSON.parse(readFileSync(policyRecordFile(a, readMachine(b).uuid), 'utf8')) as SignedPolicy;

describe('machine admin cmd-alias set <machine> <name> <text>', () => {
  it('shows the approval, asks y/N BEFORE the passphrase, signs a version 5 body, and the target accepts it', async () => {
    const asked: string[] = [];
    const prompts: string[] = [];
    const file = out();
    const r = await cli(a, ['admin', 'cmd-alias', 'set', 'laptop', 'say', 'echo hello world', '--out', file], async (l) => (prompts.push(l), pass), { ask: async (l) => (asked.push(l), 'y') });
    expect(r.code, r.err).toBe(0);
    // A new alias allows nothing by itself: one line, no review.
    expect(r.out).toContain('+ <@say> = echo hello world\n');
    expect(r.out).not.toMatch(/widens/);
    expect(asked).toHaveLength(2);
    expect(asked[0]).toMatch(/Sign on the last verified copy without reading laptop/);
    expect(asked[1]).toMatch(/Define .*<@say>/);
    expect(prompts).toHaveLength(1);
    const signed = JSON.parse(readFileSync(file, 'utf8')) as SignedPolicy;
    expect(signed.body).toMatchObject({ v: 5, version: 2, baseVersion: 1, defaults: [{ shell: SHELL, command: 'echo listed' }], aliases: [{ name: 'say', text: 'echo hello world' }] });
    expect(record().body.version).toBe(2);
    expect((await cli(b, ['policy', 'install', file])).code).toBe(0);
    expect(loadNetwork(b, now()).policy?.aliases).toEqual([{ name: 'say', text: 'echo hello world' }]);
    expect(r.out + r.err).not.toContain(pass);
  });

  it('answering n signs nothing and asks no passphrase', async () => {
    const prompts: string[] = [];
    const r = await cli(a, ['admin', 'cmd-alias', 'set', 'laptop', 'say', 'echo hi', '--out', out()], async (l) => (prompts.push(l), pass), { ask: no });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/not confirmed/);
    expect(prompts).toHaveLength(0);
    expect(record().body.version).toBe(1);
  });

  it('refuses several text arguments with the fix, before anything is asked', async () => {
    const asked: string[] = [];
    const r = await cli(a, ['admin', 'cmd-alias', 'set', 'laptop', 'say', 'echo', 'hello'], async () => pass, { ask: async (l) => (asked.push(l), 'y') });
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/ONE quoted argument/);
    expect(asked).toHaveLength(0);
  });

  it('refuses a bad name or text with the cause and "Nothing was signed"', async () => {
    const name = await alias(['set', 'laptop', 'Bad', 'echo x']);
    expect(name.code).toBe(1);
    expect(name.err).toMatch(/name/);
    expect(name.err).toMatch(/Nothing was signed/);
    const text = await alias(['set', 'laptop', 'ok', 'echo <@other>']);
    expect(text.code).toBe(1);
    expect(text.err).toMatch(/<@/);
  });

  it('an entry in alias form is then allowed with the usual command; the approval shows `expands to:` and the entry is signed as written', async () => {
    expect((await alias(['set', 'laptop', 'say', 'echo hello'])).code).toBe(0);
    const r = await allow('<@say> world');
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('"<@say> world"');
    expect(r.out).toContain('expands to: echo hello world');
    expect(r.out).toMatch(/command aliases need a recent build on "laptop".*machine cli update/);
    expect(record().body.defaults).toEqual([{ shell: SHELL, command: 'echo listed' }, { shell: SHELL, command: '<@say> world' }]);
  });

  it('a typed entry in alias form shows the template after expansion and examples computed on it', async () => {
    expect((await alias(['set', 'laptop', 'say', 'echo hello'])).code).toBe(0);
    const r = await allow('<@say> <w:name>');
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('expands to: echo hello <w:name>');
    expect(r.out).toMatch(/accepted: echo hello /);
  });

  it('an allow with an alias that is not defined is refused with the fix, nothing is asked', async () => {
    const asked: string[] = [];
    const r = await cli(a, ['admin', 'allow', 'laptop', '--shell', SHELL, '--out', out(), '--', '<@nope> x'], async () => pass, { ask: async (l) => (asked.push(l), 'y') });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/unknown command alias <@nope>/);
    expect(r.err).toMatch(/machine admin cmd-alias set/);
    expect(r.err).toMatch(/Nothing was signed/);
    // Only the choice to sign on the last verified copy (the target cannot be reached here): the policy itself is never asked.
    expect(asked).toHaveLength(1);
  });

  it('CHANGING an alias that entries use shows every use with its expansion before and after and says it widens', async () => {
    expect((await alias(['set', 'laptop', 'say', 'echo hello'])).code).toBe(0);
    expect((await allow('<@say> world')).code).toBe(0);
    const r = await alias(['set', 'laptop', 'say', 'echo OTHER']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('Command alias <@say> on "laptop": CHANGED');
    expect(r.out).toContain('old: echo hello');
    expect(r.out).toContain('new: echo OTHER');
    expect(r.out).toContain('default list #2');
    expect(r.out).toContain('was: echo hello world');
    expect(r.out).toContain('now: echo OTHER world');
    expect(r.out).toContain('widens: yes');
    expect(record().body.aliases).toEqual([{ name: 'say', text: 'echo OTHER' }]);
  });

  it('the same text again changes nothing', async () => {
    expect((await alias(['set', 'laptop', 'say', 'echo hello'])).code).toBe(0);
    const r = await alias(['set', 'laptop', 'say', 'echo hello']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/already defined/);
    expect(record().body.version).toBe(2);
  });
});

describe('machine admin cmd-alias rm <machine> <name>', () => {
  it('refuses while an entry uses it, naming the entries and the exact remove commands', async () => {
    expect((await alias(['set', 'laptop', 'say', 'echo hello'])).code).toBe(0);
    expect((await allow('<@say> world')).code).toBe(0);
    const asked: string[] = [];
    const r = await alias(['rm', 'laptop', 'say'], async (l) => (asked.push(l), 'y'));
    expect(r.code).toBe(1);
    expect(r.err).toContain('<@say> is used by 1 entry');
    expect(r.err).toContain('machine admin allow laptop --remove --index 2');
    expect(r.err).toMatch(/Nothing was signed/);
    expect(asked).toHaveLength(1);
    expect(record().body.version).toBe(3);
  });

  it('removes an unused alias (a signed restriction) and the policy goes back to the lowest version', async () => {
    expect((await alias(['set', 'laptop', 'say', 'echo hello'])).code).toBe(0);
    const r = await alias(['rm', 'laptop', 'say']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('- <@say> (was: echo hello)');
    expect(r.out).not.toContain('widens');
    expect(record().body.aliases).toBeUndefined();
    expect(record().body.v).toBe(1);
  });

  it('removing an unknown name says so and signs nothing; remove is accepted as rm', async () => {
    const r = await alias(['remove', 'laptop', 'nope']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/<@nope> is not defined on "laptop"/);
  });
});

describe('machine admin cmd-alias list <machine>, machine allowed', () => {
  it('list prints the definitions and their uses, with no passphrase', async () => {
    expect((await alias(['set', 'laptop', 'say', 'echo hello'])).code).toBe(0);
    expect((await allow('<@say> world')).code).toBe(0);
    const prompts: string[] = [];
    const r = await cli(a, ['admin', 'cmd-alias', 'list', 'laptop'], async (l) => (prompts.push(l), pass));
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('<@say> = echo hello  (used by 1 entry)');
    expect(prompts).toHaveLength(0);
  });

  it('list of a machine without alias says so', async () => {
    const r = await cli(a, ['admin', 'cmd-alias', 'list', 'laptop'], async () => pass);
    expect(r.code).toBe(0);
    expect(r.out).toContain('(no command alias)');
  });

  it('machine allowed shows the entry as signed, its expansion, and the definitions', async () => {
    expect((await alias(['set', 'laptop', 'say', 'echo hello'])).code).toBe(0);
    expect((await allow('<@say> world')).code).toBe(0);
    const r = await cli(a, ['allowed', 'laptop']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('"<@say> world"');
    expect(r.out).toContain('= echo hello world');
    expect(r.out).toContain('<@say> = echo hello');
    const json = await cli(a, ['allowed', 'laptop', '--json']);
    const parsed = JSON.parse(json.out) as { aliases?: Array<{ name: string; text: string; uses: number }> };
    expect(parsed.aliases).toEqual([{ name: 'say', text: 'echo hello', uses: 1 }]);
  });

  it('machine admin allow --list shows the same expansion', async () => {
    expect((await alias(['set', 'laptop', 'say', 'echo hello'])).code).toBe(0);
    expect((await allow('<@say> world')).code).toBe(0);
    const r = await cli(a, ['admin', 'allow', 'laptop', '--list']);
    expect(r.out).toContain('expands to: echo hello world');
    expect(r.out).toContain('<@say> = echo hello');
  });
});

describe('a block in alias form', () => {
  it('is signed as written and expanded in the summary', async () => {
    expect((await alias(['set', 'laptop', 'say', 'echo hello'])).code).toBe(0);
    const r = await cli(a, ['admin', 'block', 'laptop', '--shell', SHELL, '--out', out(), '--', '<@say> boom'], async () => pass, { ask: yes });
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('expands to: echo hello boom');
    expect(record().body.deny).toEqual([{ shell: SHELL, command: '<@say> boom' }]);
  });
});
