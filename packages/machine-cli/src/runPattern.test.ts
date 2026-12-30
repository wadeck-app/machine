import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startMachineDaemon } from './daemonEntry.js';
import type { InboxTimer } from './inboxLoop.js';
import { patternAllowCommand } from './runPattern.js';
import { cli, provision } from './testing.js';
import { parseJsonObject } from '@wadeck-app/machine-core';

// allow-set-request.md "Caller-proposed pattern", phase P1 (discovery, NO wire change): `machine run --explain-pattern` and the one-line hint.
// Nothing here sends a pattern: the request in flight stays the exact command.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const idleTimer: InboxTimer = { set: () => 0, clear: () => undefined };
const COMMAND = 'task list -p ab6b11a2';
const TEMPLATE = 'task list -p <p:hexid(8)>';

let root: string;
let a: string;
let b: string;
let address: string;
const stoppers: Array<() => Promise<void>> = [];

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-run-pattern-'));
  a = join(root, 'a');
  b = join(root, 'b');
  await provision(root, a, b, [{ shell: SHELL, command: 'echo listed' }]);
});
afterEach(async () => {
  while (stoppers.length > 0) await stoppers.pop()?.();
  rmSync(root, { recursive: true, force: true });
});

async function startTarget(): Promise<void> {
  const daemon = await startMachineDaemon(b, { port: 0, version: 'e2e', peerPort: 0, peerHost: '127.0.0.1', advertise: [], inbox: { timer: idleTimer }, log: () => undefined });
  stoppers.push(daemon.stop);
  address = `127.0.0.1:${daemon.peerPort}`;
}

describe('machine run --explain-pattern (offline: no daemon, no relay, no key)', () => {
  it('prints the template, what each placeholder stands for, what it accepts and refuses, and the Allow to ask for; exit 0', async () => {
    const r = await cli(a, ['run', '--explain-pattern', COMMAND, '--shell', 'sh']);
    expect(r.code, r.err).toBe(0);
    expect(r.err).toBe('');
    expect(r.out).toContain(`command:  ${COMMAND}`);
    expect(r.out).toContain('shell:    sh (--shell)');
    expect(r.out).toContain(`template: ${TEMPLATE}`);
    expect(r.out).toContain('p = hexid(8)  "ab6b11a2"  8 lower-case hexadecimal digits');
    expect(r.out).toContain('unmatched: none');
    expect(r.out).toMatch(/accepts:\s+task list -p 00000000/);
    expect(r.out).toMatch(/refuses:\s+task list -p /);
    expect(r.out).toContain(`machine admin allow <machine> --shell sh -- "${TEMPLATE}"`);
    // Phase P1: `--pattern` is not on the wire yet, the output must not tell the agent to use a flag that does not exist.
    expect(r.out).not.toContain('--pattern');
  });

  it('never guesses the shell silently: it says it is assumed and how to override it', async () => {
    const r = await cli(a, ['run', '--explain-pattern', COMMAND]);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/shell:\s+(sh|cmd) \(assumed: default of this machine; --shell or a machine name overrides\)/);
  });

  it('a machine name gives the default shell of that peer and its name in the Allow line; the daemon is not running, nothing connects', async () => {
    expect((await cli(a, ['peer', 'connect', 'laptop', '--shell', 'bash'])).code).toBe(0);
    const r = await cli(a, ['run', 'laptop', '--explain-pattern', COMMAND]);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('shell:    bash (default of laptop: machine peer connect laptop --shell; --shell overrides)');
    expect(r.out).toContain(`machine admin allow laptop --shell bash -- "${TEMPLATE}"`);
  });

  it('an unknown machine is a reference error, nothing is guessed', async () => {
    const r = await cli(a, ['run', 'nobody', '--explain-pattern', COMMAND]);
    expect(r.code).toBe(3);
    expect(r.err).toMatch(/nobody/);
  });

  it('lists what no type stands for in `unmatched`, with the reason', async () => {
    const r = await cli(a, ['run', '--explain-pattern', 'report make 2026-12-06 -p ab6b11a2', '--shell', 'sh']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('unmatched:');
    expect(r.out).toContain('2026-12-06  a date: no type stands for it');
  });

  it('--json: one stable v1 document on stdout (no runArgs before the flag exists)', async () => {
    const r = await cli(a, ['run', '--explain-pattern', COMMAND, '--shell', 'sh', '--json']);
    expect(r.code, r.err).toBe(0);
    const doc = parseJsonObject(r.out, 'the parsed JSON');
    expect(doc).toMatchObject({
      v: 1,
      ok: true,
      shell: 'sh',
      shellSource: 'flag',
      command: COMMAND,
      source: 'volatile',
      template: TEMPLATE,
      params: [{ label: 'p', type: 'hexid(8)', sample: 'ab6b11a2', accepts: '8 lower-case hexadecimal digits' }],
      unmatched: [],
    });
    expect(Array.isArray(doc.accepts)).toBe(true);
    expect(Array.isArray(doc.refuses)).toBe(true);
    expect(Object.keys(doc)).not.toContain('runArgs');
  });

  it('nothing varies: a distinct non-zero exit (1), the reason and the fix on stderr; --json says the same on stdout', async () => {
    const r = await cli(a, ['run', '--explain-pattern', 'task list', '--shell', 'sh']);
    expect(r.code).toBe(1);
    expect(r.out).toBe('');
    expect(r.err).toMatch(/\[fail\] no variable part.*"task list".*allow the exact command/s);
    const j = await cli(a, ['run', '--explain-pattern', 'task list', '--shell', 'sh', '--json']);
    expect(j.code).toBe(1);
    expect(JSON.parse(j.out)).toMatchObject({ v: 1, ok: false, reason: 'no-variable-token' });
    expect((JSON.parse(j.out) as { message: string }).message).toMatch(/allow the exact command/);
  });

  it('refuses what makes no sense offline, naming the flag and the fix', async () => {
    const cases: Array<[string[], RegExp]> = [
      [['run', '--explain-pattern', COMMAND, '--', 'echo', 'x'], /give the command once/],
      [['run', '--explain-pattern', COMMAND, '--times', '3'], /--times.*nothing is sent/],
      [['run', '--explain-pattern', COMMAND, '--why', 'x'], /--why.*nothing is sent/],
      [['run', '--explain-pattern', COMMAND, '--no-wait'], /--no-wait.*nothing is sent/],
      [['run', '--explain-pattern', COMMAND, '--address', '127.0.0.1:1'], /--address.*nothing is sent/],
      [['run', '--explain-pattern', ''], /needs the command/],
      [['status', '--explain-pattern', COMMAND], /only applies to `machine run`/],
      [['run', '--explain-pattern', COMMAND, '--shell', 'zsh'], /unknown shell "zsh"/],
    ];
    for (const [args, expected] of cases) {
      const r = await cli(a, args);
      expect(r.code, args.join(' ')).toBe(2);
      expect(r.err, args.join(' ')).toMatch(expected);
    }
  });

  it('is in `machine help run`, with the types, the exit codes and the counter per entry', async () => {
    const r = await cli(a, ['help', 'run']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('--explain-pattern "<command>"');
    expect(r.out).toMatch(/hexid\(n\) uuid int\(min,max\) duration\(min,max\)/);
    expect(r.out).toMatch(/--times 1 on a pattern is ONE call/);
  });

  it('is not a run: nothing is written to the run log of this machine', async () => {
    await cli(a, ['run', '--explain-pattern', COMMAND, '--shell', 'sh']);
    const log = await cli(a, ['log', '--sent', '--json']);
    expect(log.out).not.toContain(COMMAND);
  });
});

describe('the pattern of a held or refused run', () => {
  const run = (flags: string[], command: string[]) => cli(a, ['run', 'laptop', '--address', address, '--shell', SHELL, ...flags, '--', ...command], undefined, { allowLoopbackPeers: true, waitProgressMs: 100, waitNoticeMs: 30 });

  type Waiting = Array<{ id: string }>;
  const waitingOf = async (): Promise<Waiting> => (JSON.parse((await cli(b, ['requests', '--json'])).out) as { summary: { waiting: Waiting } }).summary.waiting;
  async function denyOne(): Promise<void> {
    for (let i = 0; i < 300; i++) {
      const waiting = await waitingOf();
      if (waiting.length > 0) {
        for (const w of waiting) await cli(b, ['requests', '--deny', w.id.slice(0, 8)]);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('the request was never held');
  }
  const hints = (err: string): string[] => err.split('\n').filter((l) => l.startsWith('[hint]'));

  it('a held command that is then denied: the wait notice is the only extra line, no hint is printed (a denial is not an Allow to ask for)', async () => {
    await startTarget();
    const pending = run([], ['task', 'list', '-p', 'ab6b11a2']);
    await denyOne();
    const r = await pending;
    expect(r.code).toBe(255);
    expect(hints(r.err)).toHaveLength(0);
    expect(r.err).toContain('[info] no answer yet');
    expect(r.out).toBe('');
  });

  it('a refusal that a pattern would have avoided: the Fix is the Allow of the pattern, the exact command only goes to the log; 3 lines', async () => {
    await startTarget();
    const details: string[] = [];
    const log = { output: () => undefined, detail: (t: string) => void details.push(t), path: '/cfg/logs/day.ndjson', finish: () => undefined };
    const r = await cli(a, ['run', 'laptop', '--address', address, '--shell', SHELL, '--no-wait', '--', 'task', 'list', '-p', 'ab6b11a2'], undefined, { allowLoopbackPeers: true, log });
    expect(r.code).toBe(255);
    expect(r.err).toContain('refused by laptop: not-listed:');
    expect(r.err).toContain(`Fix: on the admin machine run: machine admin allow laptop --shell ${SHELL} -- "${TEMPLATE}"\n`);
    expect(r.err.split('\n').filter((l) => l !== '')).toHaveLength(3);
    expect(hints(r.err)).toHaveLength(0);
    expect(details).toContain(`the exact command only: machine admin allow laptop --shell ${SHELL} -- "${COMMAND}"`);
  });

  it('--json: never a hint, stdout stays one document', async () => {
    await startTarget();
    const r = await run(['--no-wait', '--json'], ['task', 'list', '-p', 'ab6b11a2']);
    expect(r.code).toBe(255);
    expect(r.err).not.toContain('[hint]');
    expect(r.out).not.toContain('hint');
    expect(JSON.parse(r.out)).toMatchObject({ type: 'refused', code: 'refused:not-allowed' });
  });

  it('no changing value: no hint', async () => {
    await startTarget();
    const r = await run(['--no-wait'], ['task', 'list']);
    expect(r.code).toBe(255);
    expect(r.err).not.toContain('[hint]');
  });

  it('a command that is allowed keeps a clean stderr', async () => {
    await startTarget();
    const r = await cli(a, ['run', 'laptop', '--address', address, '--shell', SHELL, '--', 'echo', 'listed'], undefined, { allowLoopbackPeers: true, waitNoticeMs: 60_000 });
    expect(r.code, r.err).toBe(0);
    expect(r.err).toBe('');
  });
});

// The owner's Allow card already pre-selects a generic entry for a read-only command, so the caller is not told to ask for a pattern there (it would be noise).
describe('patternAllowCommand: the Allow of the pattern, for the Fix line of a refusal', () => {
  it('is the Allow of the template when a typed value varies, else undefined', () => {
    expect(patternAllowCommand('laptop', 'sh', COMMAND)).toBe(`machine admin allow laptop --shell sh -- "${TEMPLATE}"`);
    expect(patternAllowCommand('laptop', 'sh', 'echo hello')).toBeUndefined();
    expect(patternAllowCommand('box', 'sh', 'systemctl status foo.service')).toBeUndefined();
    expect(patternAllowCommand('box', 'sh', 'mytool run 3f2b8c1e-aaaa-4bbb-8ccc-0123456789ab')).toMatch(/^machine admin allow box --shell sh -- "mytool run <\w+:uuid>"$/);
  });
});
