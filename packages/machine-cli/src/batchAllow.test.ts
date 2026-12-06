import { mkdtempSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PARITY } from './parityMap.js';
import { cli } from './testing.js';

// allow-set-request.md phase 1, the part with NO wire: `machine batch-allow <machine> --manifest <file|-> --check` validates a manifest and prints a
// summary, offline (no network, no daemon, no key, no configuration directory needed). Without --check it refuses loudly: the transport is not built.

const NOT_BUILT = 'sending a set is not available yet: the transport between machines is not built (spec allow-set-request.md phase 1); use --check to validate a manifest';
const GOOD = JSON.stringify({
  v: 1,
  name: 'task remote',
  tool: 'task 2026.12.1',
  entries: [
    { id: 'flow-status', text: 'flow status', times: 50, why: 'list the flows' },
    { id: 'flow-show', text: 'flow show <flowId:name> --json', for: '30d' },
    { id: 'task-list', text: 'task list -p ab6b11a2' },
  ],
});
const BAD = JSON.stringify({ v: 1, name: 'task remote', entries: [{ id: 'one', text: 'flow show <x:text>' }, { id: 'two', text: 'flow status', times: 0 }] });

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-batch-allow-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function file(name: string, text: string): string {
  const path = join(dir, name);
  writeFileSync(path, text);
  return path;
}

const piped = (text: string | Buffer): { readStdin: () => Promise<Buffer>; stdinIsTty: boolean } => ({ readStdin: async () => Buffer.from(text), stdinIsTty: false });

describe('machine batch-allow --check (offline)', () => {
  it('validates a manifest file, prints the summary and the typed form of a changing value, exit 0, nothing on stderr', async () => {
    const r = await cli(dir, ['batch-allow', 'thinkcentre', '--manifest', file('m.json', GOOD), '--check', '--shell', 'sh']);
    expect(r.code, r.err).toBe(0);
    expect(r.err).toBe('');
    expect(r.out).toContain('[ok] manifest valid');
    expect(r.out).toContain('task remote (task 2026.12.1): 3 entries (2 exact, 1 typed)');
    expect(r.out).toContain('1. flow-status [sh] flow status  50 calls');
    expect(r.out).toContain('typed form: task list -p <p:hexid(8)>');
    expect(r.out).toContain('shell for the entries without one: sh (--shell)');
    // honest about what it did not do
    expect(r.out).toContain('thinkcentre was not resolved or contacted');
    expect(r.out).toContain('nothing was sent');
  });

  it('works in an empty configuration directory: no identity, no relay, no daemon, no key, and writes none', async () => {
    const empty = join(dir, 'never-initialised');
    mkdirSync(empty);
    const r = await cli(empty, ['batch-allow', 'nowhere', '--manifest', file('m.json', GOOD), '--check', '--shell', 'sh']);
    expect(r.code, r.err).toBe(0);
    const created = readdirSync(empty);
    for (const forbidden of ['identity.json', 'relay.json', '_secrets_', 'daemon.port.json', 'state.json', 'audit.log']) {
      expect(created, `batch-allow --check created ${forbidden}`).not.toContain(forbidden);
    }
  });

  it('reads the manifest from the standard input with -, as the pipe of a tool does', async () => {
    const r = await cli(dir, ['batch-allow', 'thinkcentre', '--manifest', '-', '--check', '--shell', 'sh'], undefined, piped(GOOD));
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('3 entries');
  });

  it('says the shell is assumed when neither --shell nor an entry gives one, and how to override it', async () => {
    const r = await cli(dir, ['batch-allow', 'thinkcentre', '--manifest', file('m.json', GOOD), '--check']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/shell for the entries without one: (sh|cmd) \(assumed: default of this machine; --shell overrides\)/);
  });

  it('checks the texts against the shell it resolved (an @ in a fixed word is refused on ps)', async () => {
    const manifest = JSON.stringify({ v: 1, name: 'x', entries: [{ id: 'a', text: 'flow @x <id:int(1,5)>' }] });
    const sh = await cli(dir, ['batch-allow', 'm', '--manifest', file('a.json', manifest), '--check', '--shell', 'sh']);
    expect(sh.code, sh.err).toBe(0);
    const ps = await cli(dir, ['batch-allow', 'm', '--manifest', file('a.json', manifest), '--check', '--shell', 'ps']);
    expect(ps.code).toBe(1);
    expect(ps.err).toMatch(/entry "a" \(#1\), field text: .*@/);
  });

  it('an invalid manifest exits 1, lists every problem with entry, field, cause and fix on stderr, and prints nothing on stdout', async () => {
    const r = await cli(dir, ['batch-allow', 'thinkcentre', '--manifest', file('bad.json', BAD), '--check', '--shell', 'sh']);
    expect(r.code).toBe(1);
    expect(r.out).toBe('');
    expect(r.err).toContain('[fail] manifest not valid: 2 problems');
    expect(r.err).toMatch(/entry "one" \(#1\), field text: .*unknown type "text".*Fix: free text is never a type/);
    expect(r.err).toMatch(/entry "two" \(#2\), field times: .*Fix: /);
    expect(r.err).toMatch(/^[\x20-\x7e\n]+$/);
  });

  it('--json valid: ONE document {v, valid:true, summary}, stderr empty', async () => {
    const r = await cli(dir, ['batch-allow', 'thinkcentre', '--manifest', file('m.json', GOOD), '--check', '--json', '--shell', 'sh']);
    expect(r.code, r.err).toBe(0);
    expect(r.err).toBe('');
    const doc = JSON.parse(r.out) as { v: number; valid: boolean; machine: string; shell: { value: string; source: string }; summary: { entries: number; exact: number; typed: number; items: Array<{ id: string; suggestion?: { template: string } }> } };
    expect(doc).toMatchObject({ v: 1, valid: true, machine: 'thinkcentre', shell: { value: 'sh', source: 'flag' } });
    expect(doc.summary).toMatchObject({ entries: 3, exact: 2, typed: 1 });
    expect(doc.summary.items[2]).toMatchObject({ id: 'task-list', suggestion: { template: 'task list -p <p:hexid(8)>' } });
    expect(r.out.trim().split('\n').filter((l) => l.startsWith('{')).length).toBe(1);
  });

  it('--json invalid: ONE document {v, valid:false, errors}, exit 1', async () => {
    const r = await cli(dir, ['batch-allow', 'thinkcentre', '--manifest', file('bad.json', BAD), '--check', '--json', '--shell', 'sh']);
    expect(r.code).toBe(1);
    const doc = JSON.parse(r.out) as { v: number; valid: boolean; errors: Array<{ entry: string; index: number; field: string; message: string; fix: string }> };
    expect(doc.valid).toBe(false);
    expect(doc.errors).toHaveLength(2);
    expect(doc.errors[0]).toMatchObject({ entry: 'one', index: 1, field: 'text' });
    expect(doc.errors[1]).toMatchObject({ entry: 'two', field: 'times' });
    expect(doc).not.toHaveProperty('summary');
  });

  it('refuses a manifest that is not UTF-8 instead of guessing a decoding', async () => {
    const r = await cli(dir, ['batch-allow', 'm', '--manifest', '-', '--check', '--shell', 'sh'], undefined, piped(Buffer.from([0x7b, 0xff, 0xfe, 0x7d])));
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/UTF-8/);
  });

  it('names a byte order mark (PowerShell pipes) and the fix', async () => {
    const r = await cli(dir, ['batch-allow', 'm', '--manifest', '-', '--check', '--shell', 'sh'], undefined, piped(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(GOOD)])));
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/byte order mark/i);
  });

  it('a file above 64 KiB is refused with its size, without being read whole', async () => {
    const r = await cli(dir, ['batch-allow', 'm', '--manifest', file('big.json', ' '.repeat(70000)), '--check', '--shell', 'sh']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/70000 bytes/);
    expect(r.err).toMatch(/64 KiB/);
  });

  it('a standard input above 64 KiB is refused too', async () => {
    const r = await cli(dir, ['batch-allow', 'm', '--manifest', '-', '--check', '--shell', 'sh'], undefined, piped(' '.repeat(70000)));
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/70000 bytes/);
  });

  it('an empty standard input is refused with the fix (the tool printed nothing)', async () => {
    const r = await cli(dir, ['batch-allow', 'm', '--manifest', '-', '--check', '--shell', 'sh'], undefined, piped(''));
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/not valid JSON/);
    expect(r.err).toMatch(/nothing else on stdout/);
  });
});

describe('machine batch-allow without --check: refused loudly, nothing is sent', () => {
  it('exits 2 with the exact message', async () => {
    const r = await cli(dir, ['batch-allow', 'thinkcentre', '--manifest', file('m.json', GOOD)]);
    expect(r.code).toBe(2);
    expect(r.out).toBe('');
    expect(r.err).toContain(NOT_BUILT);
  });

  it('refuses before reading the manifest (a bad manifest does not change the message)', async () => {
    const r = await cli(dir, ['batch-allow', 'thinkcentre', '--manifest', file('bad.json', BAD)]);
    expect(r.code).toBe(2);
    expect(r.err).toContain(NOT_BUILT);
  });

  it('with --json it still prints nothing on stdout that looks like a result', async () => {
    const r = await cli(dir, ['batch-allow', 'thinkcentre', '--manifest', file('m.json', GOOD), '--json']);
    expect(r.code).toBe(2);
    expect(r.err).toContain(NOT_BUILT);
    expect(r.out).not.toContain('"valid"');
  });
});

describe('machine batch-allow: usage errors exit 2', () => {
  it.each([
    ['no machine', ['batch-allow', '--manifest', 'x.json', '--check'], /needs the machine/],
    ['no --manifest', ['batch-allow', 'thinkcentre', '--check'], /--manifest/],
    ['two machines', ['batch-allow', 'a', 'b', '--manifest', 'x.json', '--check'], /unexpected argument "b"/],
    ['an unknown shell', ['batch-allow', 'a', '--manifest', 'x.json', '--check', '--shell', 'zsh'], /unknown shell "zsh"/],
    ['a command after --', ['batch-allow', 'a', '--manifest', 'x.json', '--check', '--', 'ls'], /"--" is only used by/],
    ['--manifest on another command', ['status', '--manifest', 'x.json'], /--manifest only applies to `machine batch-allow`/],
    ['--times (a run flag)', ['batch-allow', 'a', '--manifest', 'x.json', '--check', '--times', '3'], /--times only applies to/],
  ])('%s', async (_label, argv, message) => {
    const r = await cli(dir, argv as string[]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(message);
    expect(r.out).toBe('');
  });

  it('a missing file names the path and the fix, exit 2', async () => {
    const r = await cli(dir, ['batch-allow', 'a', '--manifest', join(dir, 'nope.json'), '--check', '--shell', 'sh']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/cannot read the file/);
    expect(r.err).toContain('nope.json');
  });

  it('a directory is not a manifest', async () => {
    const r = await cli(dir, ['batch-allow', 'a', '--manifest', dir, '--check', '--shell', 'sh']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/not a file/);
  });

  it('- on a terminal is refused instead of waiting for typed input', async () => {
    const r = await cli(dir, ['batch-allow', 'a', '--manifest', '-', '--check', '--shell', 'sh'], undefined, { readStdin: async () => Buffer.from(''), stdinIsTty: true });
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/terminal/);
    expect(r.err).toMatch(/pipe/);
  });

  it('the options of the spec that are not built say so (they are not an unknown typo)', async () => {
    for (const flag of ['--status', '--withdraw', '--ttl', '--wait', '--why']) {
      const r = await cli(dir, ['batch-allow', 'a', '--manifest', 'x.json', '--check', flag, ...(flag === '--status' ? [] : ['1'])]);
      expect(r.code, flag).toBe(2);
      expect(r.err, flag).toContain(`${flag} is not available yet`);
    }
    // on another command they are not silently accepted
    const other = await cli(dir, ['status', '--ttl', '1h']);
    expect(other.code).toBe(2);
    expect(other.err).toMatch(/only apply to `machine batch-allow`/);
  });
});

describe('machine batch-allow in the help and the parity guard', () => {
  it('is listed in the global help, with --check and the exit codes', async () => {
    const out = (await cli(dir, ['--help'])).out;
    expect(out).toMatch(/batch-allow <machine> --manifest <file\|-> --check .*\[--json\]/);
    expect(out).toContain('OFFLINE');
    expect(out).toContain('NOT BUILT: sending the set');
    expect(out).toContain('Exit 0 valid, 1 invalid');
  });

  it('has a parity entry that says why the page does not offer it', () => {
    const entry = PARITY['batch-allow'];
    expect(entry?.kind).toBe('planned');
    expect(entry && 'reason' in entry ? entry.reason.length : 0).toBeGreaterThan(30);
  });
});
