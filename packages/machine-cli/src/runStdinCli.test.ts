import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunOptions, RunResult } from '@wadeck-app/machine-exec/src/run.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startMachineDaemon } from './daemonEntry.js';
import type { InboxTimer } from './inboxLoop.js';
import { cli, provision } from './testing.js';
import { parseJsonObject, type InputDeclaration } from '@wadeck-app/machine-core';

// `machine run <machine> --stdin <file|-> ... --json` end to end (stdin-input.md, decisions 114 and D5): a real daemon on loopback, a stand-in for the executor
// that records what reached the command, and the documents `--json` prints for EVERY outcome.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const idleTimer: InboxTimer = { set: () => 0, clear: () => undefined };
const JSON_INPUT: InputDeclaration = { format: 'json',maxBytes: 4096, chars: ['letters', 'digits', 'space', 'punct', 'json'] };
const okResult: RunResult = { exitCode: 0, stdout: 'done', stderr: '', timedOut: false, truncated: false, outputNotUtf8: false, durationMs: 4 };

let root: string;
let a: string;
let b: string;
let address: string;
let runs: RunOptions[];
const stoppers: Array<() => Promise<void>> = [];

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-stdin-cli-'));
  a = join(root, 'a');
  b = join(root, 'b');
  runs = [];
  await provision(root, a, b, [{ shell: SHELL, command: 'task remote-call', input: JSON_INPUT }, { shell: SHELL, command: 'plain command' }]);
  const daemon = await startMachineDaemon(b, {
    port: 0,
    version: 'e2e',
    peerPort: 0,
    peerHost: '127.0.0.1',
    advertise: [],
    inbox: { timer: idleTimer },
    exec: { run: async (o) => (runs.push(o), okResult) },
    log: () => undefined,
  });
  stoppers.push(daemon.stop);
  address = `127.0.0.1:${daemon.peerPort}`;
});
afterEach(async () => {
  while (stoppers.length > 0) await stoppers.pop()?.();
  rmSync(root, { recursive: true, force: true });
});

const run = async (extra: string[], command: string[], io: Parameters<typeof cli>[3] = {}) =>
  cli(a, ['run', 'laptop', '--address', address, '--shell', SHELL, '--no-wait', '--no-wake', '--json', ...extra, '--', ...command], undefined, { allowLoopbackPeers: true, ...io });
const doc = (out: string): Record<string, unknown> => {
  // exactly ONE document on stdout
  expect(out.trim().length, 'stdout is empty').toBeGreaterThan(0);
  return parseJsonObject(out, 'the parsed JSON');
};
const shapeOf = (value: object): Record<string, string> => Object.fromEntries(Object.entries(value).sort(([x], [y]) => x.localeCompare(y)).map(([k, v]) => [k, v === null ? 'null' : typeof v]));

describe('machine run --stdin', () => {
  it('`--stdin -` with --json --no-wait --no-wake --shell sends the local stdin to the command, byte for byte', async () => {
    const payload = Buffer.from('{"op": "get", "id": 12}\n');
    const r = await run(['--stdin', '-'], ['task', 'remote-call'], { readStdin: async () => payload });
    expect(r.code, r.err).toBe(0);
    expect(doc(r.out)).toMatchObject({ type: 'result', code: 'ok', exitCode: 0, stdout: 'done' });
    expect(runs).toHaveLength(1);
    expect(Buffer.from(runs[0]?.stdin as Uint8Array).equals(payload)).toBe(true);
    // the command line is the typed command, nothing else
    expect(runs[0]?.command).toBe('task remote-call');
  });

  it('`--stdin <file>` reads the file', async () => {
    const file = join(root, 'request.json');
    writeFileSync(file, '{"op":"add"}');
    const r = await run(['--stdin', file], ['task', 'remote-call']);
    expect(r.code, r.err).toBe(0);
    expect(Buffer.from(runs[0]?.stdin as Uint8Array).toString('utf8')).toBe('{"op":"add"}');
  });

  it('without --stdin the local stdin is never read and the command gets none', async () => {
    let read = false;
    const r = await run([], ['plain', 'command'], { readStdin: async () => ((read = true), Buffer.alloc(0)) });
    expect(r.code, r.err).toBe(0);
    expect(read).toBe(false);
    expect(runs[0]?.stdin).toBeUndefined();
  });

  it('a file that does not exist is a usage error naming it, and nothing is sent', async () => {
    const r = await run(['--stdin', join(root, 'missing.json')], ['task', 'remote-call']);
    expect(r.code).toBe(255);
    expect(doc(r.out)).toMatchObject({ type: 'error', code: 'usage' });
    expect(String(doc(r.out).message)).toContain('missing.json');
    expect(runs).toHaveLength(0);
  });

  it('`--stdin -` on a terminal is a usage error that says to pipe the payload', async () => {
    const r = await run(['--stdin', '-'], ['task', 'remote-call'], { stdinIsTty: true });
    expect(r.code).toBe(255);
    expect(doc(r.out)).toMatchObject({ code: 'usage' });
    expect(String(doc(r.out).message)).toMatch(/Nothing was sent\. Fix: cat request\.json \| machine run laptop --stdin - -- /);
    expect(runs).toHaveLength(0);
  });

  it('a payload above 512 KiB is refused locally with refused:input-too-large and nothing is sent', async () => {
    const r = await run(['--stdin', '-'], ['task', 'remote-call'], { readStdin: async () => Buffer.alloc(512 * 1024 + 1, 0x61) });
    expect(r.code).toBe(255);
    expect(doc(r.out)).toMatchObject({ type: 'refused', code: 'refused:input-too-large' });
    expect(runs).toHaveLength(0);
  });

  it('`--stdin` without a value is a usage error', async () => {
    const r = await run(['--stdin'], ['task', 'remote-call']);
    expect(r.code).toBe(2);
    expect(doc(r.out)).toMatchObject({ code: 'usage' });
  });
});

// D-stdin-caller-declared: the caller declares the input as a rule when the command is not allowed yet; the entry still decides.
describe('machine run --stdin-format/--stdin-chars/--stdin-max', () => {
  const DECL = ['--stdin-format', 'json', '--stdin-chars', 'letters+digits+space+punct', '--stdin-max', '1k'];
  const body = (text: string) => ({ readStdin: async () => Buffer.from(text) });

  it('a command already allowed works with NO declaration (unchanged)', async () => {
    const r = await run(['--stdin', '-'], ['task', 'remote-call'], body('{"op":"get"}'));
    expect(r.code, r.err).toBe(0);
  });

  it('a command already allowed accepts a consistent declaration', async () => {
    const r = await run(['--stdin', '-', ...DECL], ['task', 'remote-call'], body('{"op":"get"}'));
    expect(r.code, r.err).toBe(0);
    expect(runs).toHaveLength(1);
  });

  it('not allowed, a payload and no declaration: refused:input-declaration-missing, exit 255, the exact flags are named, the payload never printed', async () => {
    const r = await run(['--stdin', '-'], ['not', 'listed'], body('{"token":"SECRETTOKENxyz"}'));
    expect(r.code).toBe(255);
    const d = doc(r.out);
    expect(d).toMatchObject({ type: 'refused', code: 'refused:input-declaration-missing', reason: 'input-declaration-missing', exitCode: null });
    expect(r.err).toContain('--stdin-format <text|json> --stdin-chars <families> [--stdin-max <n>k]');
    expect(r.err).toContain('machine admin allow --help');
    expect(r.out + r.err).not.toContain('SECRETTOKEN');
    expect(runs).toHaveLength(0);
  });

  it('a command that can never be allowed (decision 123): refused:cannot-be-allowed at once, even with a payload and no declaration, never held, the message names the text', async () => {
    const r = await run(['--stdin', '-'], ['echo', '<name>'], body('{"token":"SECRETTOKENxyz"}'));
    expect(r.code).toBe(255);
    expect(doc(r.out)).toMatchObject({ type: 'refused', code: 'refused:cannot-be-allowed', reason: 'cannot-be-allowed', exitCode: null });
    expect(r.err).toMatch(/refused by laptop: cannot-be-allowed: this command can never be allowed: word 2 \(character 6\) "<name>"/);
    expect(r.out + r.err).not.toContain('SECRETTOKEN');
    expect(runs).toHaveLength(0);
  });

  it('with the default wait the same command is refused at once too: the caller is not left waiting', async () => {
    const r = await cli(a, ['run', 'laptop', '--address', address, '--shell', SHELL, '--no-wake', '--', 'echo', '<name>'], undefined, { allowLoopbackPeers: true });
    expect(r.code).toBe(255);
    expect(r.err).toMatch(/refused by laptop: cannot-be-allowed: .*"<name>"/);
    expect(r.err).not.toMatch(/waiting up to|did not hold/);
  });

  it('not allowed, with a declaration: the plain not-allowed refusal (the declaration is valid, nothing is held with --no-wait)', async () => {
    const r = await run(['--stdin', '-', ...DECL], ['not', 'listed'], body('{"op":"get"}'));
    expect(doc(r.out)).toMatchObject({ code: 'refused:not-allowed' });
  });

  it('the payload must satisfy its own declaration: refused:input-chars although the entry would accept it', async () => {
    const r = await run(['--stdin', '-', '--stdin-format', 'json', '--stdin-chars', 'letters+space'], ['task', 'remote-call'], body('{"n":12}'));
    expect(r.code).toBe(255);
    expect(doc(r.out)).toMatchObject({ code: 'refused:input-chars' });
    expect(runs).toHaveLength(0);
  });

  it('a declaration the entry does not cover: refused:input-not-allowed naming the mismatch, no payload', async () => {
    const r = await run(['--stdin', '-', '--stdin-format', 'json', '--stdin-chars', 'letters+space', '--stdin-max', '8k'], ['task', 'remote-call'], body('{"op":"SECRETTOKENxyz"}'));
    expect(doc(r.out)).toMatchObject({ code: 'refused:input-not-allowed' });
    expect(r.err).toMatch(/8 KiB.*4 KiB/);
    expect(r.out + r.err).not.toContain('SECRETTOKEN');
  });

  it.each([
    ['--stdin-format without --stdin', ['--stdin-format', 'json', '--stdin-chars', 'letters'], /--stdin <file\|->/],
    ['--stdin-chars without --stdin-format', ['--stdin', '-', '--stdin-chars', 'letters'], /--stdin-format/],
    ['--stdin-max without --stdin-format', ['--stdin', '-', '--stdin-max', '8k'], /--stdin-format/],
    ['--stdin-format without --stdin-chars', ['--stdin', '-', '--stdin-format', 'json'], /--stdin-chars/],
    ['an unknown format', ['--stdin', '-', '--stdin-format', 'xml', '--stdin-chars', 'letters'], /text or json/],
    ['an unknown family', ['--stdin', '-', '--stdin-format', 'text', '--stdin-chars', 'nope'], /not a family/],
    ['a maximum above 512k', ['--stdin', '-', '--stdin-format', 'text', '--stdin-chars', 'letters', '--stdin-max', '513k'], /512k/],
    ['the json family with the text format', ['--stdin', '-', '--stdin-format', 'text', '--stdin-chars', 'letters+json'], /--stdin-format json/],
  ])('%s is a usage error and nothing is sent', async (_name, flags, message) => {
    const r = await run(flags, ['task', 'remote-call'], body('{}'));
    expect(doc(r.out)).toMatchObject({ code: 'usage' });
    expect(r.err).toMatch(message);
    expect(runs).toHaveLength(0);
  });

  it('--stdin-format is a flag of `machine run` only', async () => {
    const r = await cli(a, ['allowed', 'laptop', '--stdin-format', 'json']);
    expect(r.code).toBe(2);
    expect(r.err).toContain('--stdin-format');
    expect(r.err).toContain('machine run');
  });
});

describe('machine run --json: every outcome is exactly one document with a stable code', () => {
  it('a command that ran: the answer of the peer plus code and message (full shape)', async () => {
    const r = await run([], ['plain', 'command']);
    expect(shapeOf(doc(r.out))).toEqual({ code: 'string', durationMs: 'number', exitCode: 'number', id: 'string', message: 'string', outputNotUtf8: 'boolean', stderr: 'string', stdout: 'string', timedOut: 'boolean', truncated: 'boolean', type: 'string' });
  });

  it('refused:not-allowed (exit 255, stderr keeps the human text)', async () => {
    const r = await run([], ['not', 'listed']);
    expect(r.code).toBe(255);
    const d = doc(r.out);
    expect(d).toMatchObject({ type: 'refused', code: 'refused:not-allowed', reason: 'not-listed', exitCode: null, stdout: '', stderr: '', timedOut: false, truncated: false });
    expect(shapeOf(d)).toEqual({ code: 'string', exitCode: 'null', id: 'string', message: 'string', reason: 'string', stderr: 'string', stdout: 'string', timedOut: 'boolean', truncated: 'boolean', type: 'string' });
    expect(String(d.message)).toMatch(/refused by laptop/);
    expect(r.err).toMatch(/refused by laptop/);
  });

  it('refused:input-not-allowed: the command is allowed, its entry declares no input', async () => {
    const r = await run(['--stdin', '-'], ['plain', 'command'], { readStdin: async () => Buffer.from('{}') });
    expect(r.code).toBe(255);
    expect(doc(r.out)).toMatchObject({ type: 'refused', code: 'refused:input-not-allowed' });
    expect(runs).toHaveLength(0);
  });

  it('refused:input-chars and refused:input-format name the cause and never print the payload', async () => {
    const chars = await run(['--stdin', '-'], ['task', 'remote-call'], { readStdin: async () => Buffer.from('{"a":"x;y"}') });
    expect(doc(chars.out)).toMatchObject({ code: 'refused:input-chars' });
    expect(chars.out + chars.err).not.toContain('x;y');
    const format = await run(['--stdin', '-'], ['task', 'remote-call'], { readStdin: async () => Buffer.from('{"a":') });
    expect(doc(format.out)).toMatchObject({ code: 'refused:input-format' });
  });

  it('refused:input-too-large names the maximum of the entry', async () => {
    const r = await run(['--stdin', '-'], ['task', 'remote-call'], { readStdin: async () => Buffer.from(`{"a":"${'a'.repeat(5000)}"}`) });
    expect(doc(r.out)).toMatchObject({ code: 'refused:input-too-large' });
    expect(String(doc(r.out).message)).toMatch(/4096/);
  });

  it('unknown-machine', async () => {
    const r = await cli(a, ['run', 'nobody', '--no-wait', '--json', '--', 'x'], undefined, { allowLoopbackPeers: true });
    expect(r.code).toBe(255);
    expect(doc(r.out)).toMatchObject({ type: 'error', code: 'unknown-machine' });
    expect(r.err).toMatch(/nobody/);
  });

  it('usage (no command), exit code unchanged', async () => {
    const r = await cli(a, ['run', 'laptop', '--json'], undefined, { allowLoopbackPeers: true });
    expect(r.code).toBe(255);
    expect(doc(r.out)).toMatchObject({ type: 'error', code: 'usage' });
  });

  it('usage at the level of the command line (an unknown option), exit 2 unchanged', async () => {
    const r = await cli(a, ['run', 'laptop', '--json', '--frobnicate', '--', 'x'], undefined, { allowLoopbackPeers: true });
    expect(r.code).toBe(2);
    expect(doc(r.out)).toMatchObject({ type: 'error', code: 'usage' });
  });

  it('unreachable: nobody listens at the address', async () => {
    const r = await cli(a, ['run', 'laptop', '--address', '127.0.0.1:1', '--shell', SHELL, '--no-wait', '--no-wake', '--json', '--', 'plain command'], undefined, { allowLoopbackPeers: true });
    expect(r.code).toBe(255);
    expect(doc(r.out)).toMatchObject({ type: 'error', code: 'unreachable' });
  });

  it('without --json nothing is printed on stdout for a refusal (as before)', async () => {
    const r = await cli(a, ['run', 'laptop', '--address', address, '--shell', SHELL, '--no-wait', '--no-wake', '--', 'not listed'], undefined, { allowLoopbackPeers: true });
    expect(r.code).toBe(255);
    expect(r.out).toBe('');
    expect(r.err).toMatch(/refused by laptop/);
  });
});
