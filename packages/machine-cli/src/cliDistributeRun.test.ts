import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runDistribute } from './cliDistribute.js';
import type { CommandContext } from './cliTypes.js';
import type { DistributePort, LogResult } from './distributeTypes.js';
import { logSettingsFile } from './log/logSettings.js';
import { createOut } from './out.js';
import { cli } from './testing.js';

// `machine distribute [--stdin] -- <command words...>` (D-LOG-12): submits the text of an alias command (and the standard input as its body) on the internal topic `cmd`.

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-distribute-run-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function fake(answer: LogResult = { state: 'done', index: 3 }): { port: DistributePort; submitted: Array<{ text: string; stdin?: string }> } {
  const submitted: Array<{ text: string; stdin?: string }> = [];
  return {
    submitted,
    port: { daemonRunning: () => true, submit: async (_d, c) => (submitted.push(c), { ok: true, id: 'cmd-5', daemon: { protocol: '1.0.0', accepts: '>=1.0.0 <2.0.0' } }), result: async () => answer, watch: async () => { throw new Error('the result is final: no watch expected'); }, release: async () => undefined, after: () => () => undefined, precheck: () => ({ refused: [], unknown: [] }), status: async () => ({ applied: 0, decided: 0 }), acknowledge: async () => undefined, actors: async () => [], blobStatus: async () => { throw new Error('no attachment is sent here'); } },
  };
}
async function run(rest: string[], f: ReturnType<typeof fake>, args: Record<string, unknown> = {}, io: Record<string, unknown> = {}): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const o = createOut({ stdout: (t) => void (out += t), stderr: (t) => void (err += t), detail: () => undefined, logPath: undefined, verbose: false, json: false });
  const ctx = { args: { json: false, passthrough: [], ...args }, rest, io, configDir: dir, env: {}, out: o } as unknown as CommandContext;
  return { code: await runDistribute(ctx, f.port), out, err };
}

describe('distribute [--stdin] -- <command>', () => {
  it('submits the words after -- as the text on the internal topic cmd and prints done (a word may look like an option)', async () => {
    const f = fake();
    const r = await run([], f, { passthrough: ['<@queue>', 'push', 'build.done', '--stdin'] });
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('done (entry 3)');
    expect(f.submitted).toEqual([{ text: '<@queue> push build.done --stdin' }]);
  });

  it('--stdin reads the standard input as the replicated body', async () => {
    const f = fake();
    const r = await run([], f, { passthrough: ['<@queue>', 'push', 'x'], sendStdin: true }, { readStdin: async () => Buffer.from('{"a":1}'), stdinIsTty: false });
    expect(r.code, r.err).toBe(0);
    expect(f.submitted).toEqual([{ text: '<@queue> push x', stdin: '{"a":1}' }]);
  });

  it('a body that is not valid UTF-8 text is refused (the replicated command is JSON text)', async () => {
    const f = fake();
    const r = await run([], f, { passthrough: ['<@queue>', 'push', 'x'], sendStdin: true }, { readStdin: async () => Buffer.from([0xff, 0xfe, 0x00]), stdinIsTty: false });
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/UTF-8.*Fix:/s);
    expect(f.submitted).toEqual([]);
  });

  it('a plain command (not an alias) is replicated too: the text is never required to start with <@', async () => {
    const f = fake();
    const r = await run([], f, { passthrough: ['echo', 'hello'] });
    expect(r.code, r.err).toBe(0);
    expect(f.submitted).toEqual([{ text: 'echo hello' }]);
  });

  it('words without -- are a usage error with the fix, nothing submitted', async () => {
    const f = fake();
    for (const rest of [['push', 'x'], ['<@queue>', 'push', 'x']]) {
      const r = await run(rest, f);
      expect(r.code).toBe(2);
      expect(r.err).toMatch(/unknown distribute verb.*Fix: machine distribute -- <command>/s);
    }
    expect(f.submitted).toEqual([]);
  });

  it('-- after a verb is a usage error (result takes no command)', async () => {
    const f = fake();
    const r = await run(['result', 'abc'], f, { passthrough: ['x'] });
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/Fix:/);
    expect(f.submitted).toEqual([]);
  });

  it('no verb and no command: usage error', async () => {
    const f = fake();
    expect((await run([], f)).code).toBe(2);
  });

  it('refuses text the target would refuse anyway (non printable, over 2048 characters)', async () => {
    const f = fake();
    expect((await run([], f, { passthrough: ['<@q>', 'caf\u00e9'] })).code).toBe(2);
    expect((await run([], f, { passthrough: ['<@q>', 'x'.repeat(2100)] })).code).toBe(2);
    expect(f.submitted).toEqual([]);
  });

  it('size check at submit: the command above log.maxCommandBytes is refused with the numbers and the fix', async () => {
    writeFileSync(logSettingsFile(dir), JSON.stringify({ v: 1, maxCommandBytes: 100 }));
    const f = fake();
    const r = await run([], f, { passthrough: ['<@queue>', 'push', 'x'], sendStdin: true }, { readStdin: async () => Buffer.from('y'.repeat(500)), stdinIsTty: false });
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/\d+ bytes.*100.*maxCommandBytes.*Nothing was submitted.*Fix:/s);
    expect(f.submitted).toEqual([]);
  });

  it('a result refused by the tool is shown as such (exit 0: not a failure)', async () => {
    const f = fake({ state: 'done', kind: 'refused', reason: 'no such task', index: 4 });
    const r = await run([], f, { passthrough: ['<@queue>', 'push', 'x'] });
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/refused by the tool.*no such task/);
  });

  it('a note of the tool is printed on its own line after done', async () => {
    const f = fake({ state: 'done', note: 'config is deprecated', index: 4 });
    const r = await run([], f, { passthrough: ['<@queue>', 'push', 'x'] });
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^done \(entry 4\)\nnote: config is deprecated\n/);
  });

  it('the removed verbs note, tally, submit and applier are a usage error with the fix, nothing submitted', async () => {
    const f = fake();
    for (const rest of [['note', 'add', 'x'], ['note', 'list'], ['tally', 'show'], ['submit'], ['applier', 'list']]) {
      const r = await run(rest, f);
      expect(r.code, rest.join(' ')).toBe(2);
      expect(r.err, rest.join(' ')).toMatch(new RegExp(`unknown distribute verb "${rest[0]}".*Fix: machine distribute -- <command>`, 's'));
    }
    expect(f.submitted).toEqual([]);
  });

  it('the removed verbs are a usage error through the real command line parser too', async () => {
    for (const argv of [['distribute', 'note', 'add', 'x'], ['distribute', 'submit', '--topic', 'task', '--args-file', 'a.json'], ['distribute', 'applier', 'list']]) {
      const r = await cli(dir, argv);
      expect(r.code, argv.join(' ')).toBe(2);
      expect(r.err, argv.join(' ')).toMatch(/unknown (distribute verb|option)/);
    }
  });
});

describe('machine distribute -- <command>, through the real command line parser', () => {
  it('accepts a bare --stdin and a command after --, even when it holds --stdin (no daemon: exit 1 with the daemon fix, not a usage error)', async () => {
    const r = await cli(dir, ['distribute', '--stdin', '--', '<@queue>', 'push', 'x', '--stdin', '--other'], undefined, { readStdin: async () => Buffer.from('b'), stdinIsTty: false });
    expect(r.err).not.toMatch(/unknown option|only introduces|only applies/);
    expect(r.err).toMatch(/daemon is not running.*machine daemon/s);
    expect(r.code).toBe(1);
  });
  it('the help of distribute lists run, and every line of the main help stays under 120 characters', async () => {
    const r = await cli(dir, ['help']);
    expect(r.out).toMatch(/distribute \[--stdin\] -- <command/);
    for (const line of r.out.split('\n')) expect(line.length, line).toBeLessThanOrEqual(120);
    const topic = await cli(dir, ['help', 'distribute']);
    expect(topic.out).toMatch(/\[--stdin\] -- <command words/);
  });
});
