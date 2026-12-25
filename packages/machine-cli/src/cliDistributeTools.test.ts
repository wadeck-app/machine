import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runDistribute } from './cliDistribute.js';
import type { CommandContext } from './cliTypes.js';
import type { DistributePort, LogResult } from './distributeTypes.js';
import { createOut } from './out.js';
import { tallyFile } from './tallyApplier.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-distribute-tools-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function fake(answer: LogResult = { state: 'done', index: 2 }, running = true): { port: DistributePort; submitted: Array<{ topic: string; args: unknown }> } {
  const submitted: Array<{ topic: string; args: unknown }> = [];
  let ms = 0;
  return {
    submitted,
    port: { daemonRunning: () => running, submit: async (_d, c) => (submitted.push(c), { id: 'cmd-9' }), result: async () => answer, sleep: async (n) => void (ms += n), nowMs: () => ms },
  };
}
async function run(rest: string[], f: ReturnType<typeof fake>, args: Record<string, unknown> = {}): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const o = createOut({ stdout: (t) => void (out += t), stderr: (t) => void (err += t), detail: () => undefined, logPath: undefined, verbose: false, json: false });
  const ctx = { args: { json: false, ...args }, rest, io: {}, configDir: dir, env: {}, out: o } as unknown as CommandContext;
  return { code: await runDistribute(ctx, f.port), out, err };
}

describe('distribute tally', () => {
  it('incr submits {op:incr, by} (default 1) and prints done', async () => {
    const f = fake();
    expect((await run(['tally', 'incr'], f)).out).toContain('done (entry 2)');
    await run(['tally', 'incr'], f, { by: '7' });
    expect(f.submitted).toEqual([{ topic: 'tally', args: { op: 'incr', by: 1 } }, { topic: 'tally', args: { op: 'incr', by: 7 } }]);
  });
  it('refuses a bad --by before any submit (exit 2)', async () => {
    const f = fake();
    for (const by of ['0', '1001', 'x', '2.5']) expect((await run(['tally', 'incr'], f, { by })).code).toBe(2);
    expect(f.submitted).toEqual([]);
  });
  it('reset submits {op:reset}; extra words are a usage error', async () => {
    const f = fake();
    expect((await run(['tally', 'reset'], f)).code).toBe(0);
    expect(f.submitted).toEqual([{ topic: 'tally', args: { op: 'reset' } }]);
    expect((await run(['tally', 'reset', 'now'], f)).code).toBe(2);
    expect((await run(['tally', 'nope'], f)).code).toBe(2);
  });
  it('show reads the local file, no daemon needed', async () => {
    const f = fake(undefined, false);
    expect((await run(['tally', 'show'], f)).out).toContain('0');
    mkdirSync(join(dir, 'log'), { recursive: true });
    writeFileSync(tallyFile(dir), JSON.stringify({ appliedUpTo: 4, total: 42 }));
    expect((await run(['tally', 'show'], f)).out).toContain('42');
  });
  it('a damaged tally file is an error naming the file (exit 1)', async () => {
    mkdirSync(join(dir, 'log'), { recursive: true });
    writeFileSync(tallyFile(dir), '{nope');
    const r = await run(['tally', 'show'], fake());
    expect(r.code).toBe(1);
    expect(r.err).toContain('tally.json');
  });
});

describe('distribute submit', () => {
  const argsFile = (content: string): string => {
    const p = join(dir, 'args.json');
    writeFileSync(p, content);
    return p;
  };
  it('submits the topic and the JSON object of the file and prints done', async () => {
    const f = fake();
    const r = await run(['submit'], f, { topic: 'task', argsFile: argsFile('{"op":"new","title":"x"}') });
    expect(r.code).toBe(0);
    expect(r.out).toContain('done (entry 2)');
    expect(f.submitted).toEqual([{ topic: 'task', args: { op: 'new', title: 'x' } }]);
  });
  it('queued: prints the id and the check command', async () => {
    const r = await run(['submit'], fake({ state: 'pending', reason: 'peer off' }), { topic: 'task', argsFile: argsFile('{}') });
    expect(r.out).toContain('queued as cmd-9; check with: machine distribute result cmd-9');
  });
  it('refuses, before any submit, a missing option, an unreadable file, bad JSON, a non-object and a file over 16 KiB', async () => {
    const f = fake();
    expect((await run(['submit'], f, { argsFile: argsFile('{}') })).err).toContain('--topic');
    expect((await run(['submit'], f, { topic: 't' })).err).toContain('--args-file');
    const missing = await run(['submit'], f, { topic: 't', argsFile: join(dir, 'nope.json') });
    expect(missing.code).toBe(2);
    expect(missing.err).toContain('nope.json');
    expect((await run(['submit'], f, { topic: 't', argsFile: argsFile('{x') })).err).toContain('not valid JSON');
    expect((await run(['submit'], f, { topic: 't', argsFile: argsFile('[1]') })).err).toContain('JSON object');
    expect((await run(['submit'], f, { topic: 't', argsFile: argsFile(JSON.stringify({ a: 'x'.repeat(16384) })) })).err).toContain('16 KiB');
    expect((await run(['submit'], f, { topic: 'Bad Topic', argsFile: argsFile('{}') })).code).toBe(2);
    expect(f.submitted).toEqual([]);
  });
  it('daemon not running: loud, nothing submitted', async () => {
    const f = fake(undefined, false);
    const r = await run(['submit'], f, { topic: 't', argsFile: argsFile('{}') });
    expect(r.code).toBe(1);
    expect(r.err).toContain('Fix: machine daemon');
  });
});
