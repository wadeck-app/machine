import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runDistribute } from './cliDistribute.js';
import type { CommandContext } from './cliTypes.js';
import type { DistributePort, LogResult } from './distributeTypes.js';
import { distributeSettingsFile } from './distributeSettings.js';
import { createOut } from './out.js';
import { notesFile } from './notesApplier.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-distribute-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

interface Fake {
  port: DistributePort;
  submitted: Array<{ topic: string; args: unknown }>;
  polls: number;
  clock: { ms: number };
}

/** `answers`: what each poll of result() returns, the last one repeats. */
function fakePort(answers: LogResult[], over: Partial<DistributePort> = {}): Fake {
  const f: Fake = { submitted: [], polls: 0, clock: { ms: 0 }, port: undefined as unknown as DistributePort };
  f.port = {
    daemonRunning: () => true,
    submit: async (_d, cmd) => {
      f.submitted.push(cmd);
      return { id: 'cmd-1' };
    },
    result: async () => answers[Math.min(f.polls++, answers.length - 1)] as LogResult,
    sleep: async (ms) => void (f.clock.ms += ms),
    nowMs: () => f.clock.ms,
    ...over,
  };
  return f;
}

async function run(rest: string[], fake: Fake, json = false): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const o = createOut({ stdout: (t) => void (out += t), stderr: (t) => void (err += t), detail: () => undefined, logPath: undefined, verbose: false, json });
  const ctx = { args: { json }, rest, io: {}, configDir: dir, env: {}, out: o } as unknown as CommandContext;
  const code = await runDistribute(ctx, fake.port);
  return { code, out, err };
}

describe('machine distribute note add', () => {
  it('submits, waits and prints done with the entry index (exit 0)', async () => {
    const f = fakePort([{ state: 'pending' }, { state: 'done', index: 7 }]);
    const r = await run(['note', 'add', 'hello', 'world'], f);
    expect(r.code).toBe(0);
    expect(r.out).toContain('done (entry 7)');
    expect(f.submitted).toEqual([{ topic: 'note', args: { op: 'add', text: 'hello world' } }]);
    expect(f.clock.ms).toBe(500);
  });

  it('after waitSeconds from the settings file, prints the reason and the check command (exit 0)', async () => {
    writeFileSync(distributeSettingsFile(dir), JSON.stringify({ v: 1, waitSeconds: 2 }));
    const f = fakePort([{ state: 'pending', reason: 'not enough machines reachable' }]);
    const r = await run(['note', 'add', 'x'], f);
    expect(r.code).toBe(0);
    expect(r.out).toContain('not enough machines reachable');
    expect(r.out).toContain('queued as cmd-1; check with: machine distribute result cmd-1');
    expect(f.clock.ms).toBe(2000);
  });

  it('default wait is 20 s', async () => {
    const f = fakePort([{ state: 'pending' }]);
    await run(['note', 'add', 'x'], f);
    expect(f.clock.ms).toBe(20000);
  });

  it('failed prints cause and fix, exit 1', async () => {
    const f = fakePort([{ state: 'failed', reason: 'sender no longer trusted', fix: 'machine list' }]);
    const r = await run(['note', 'add', 'x'], f);
    expect(r.code).toBe(1);
    expect(r.err).toContain('[fail] sender no longer trusted');
    expect(r.err).toContain('Fix: machine list');
  });

  it('refuses an invalid text before any submit (exit 2)', async () => {
    const f = fakePort([{ state: 'done' }]);
    expect((await run(['note', 'add'], f)).code).toBe(2);
    expect((await run(['note', 'add', 'x'.repeat(501)], f)).code).toBe(2);
    expect((await run(['note', 'add', 'a\nb'], f)).err).toContain('printable');
    expect(f.submitted).toEqual([]);
  });

  it('daemon not running: loud error naming the fix, nothing submitted', async () => {
    const f = fakePort([{ state: 'done' }], { daemonRunning: () => false });
    const r = await run(['note', 'add', 'x'], f);
    expect(r.code).toBe(1);
    expect(r.err).toContain('daemon is not running');
    expect(r.err).toContain('Fix: machine daemon');
    expect(f.submitted).toEqual([]);
  });

  it('a submit that throws is a failure with the cause and a fix', async () => {
    const f = fakePort([], { submit: async () => { throw new Error('connect ECONNREFUSED'); } });
    const r = await run(['note', 'add', 'x'], f);
    expect(r.code).toBe(1);
    expect(r.err).toContain('ECONNREFUSED');
    expect(r.err).toContain('Fix:');
  });

  it('--json prints one document', async () => {
    const f = fakePort([{ state: 'done', index: 3 }]);
    const r = await run(['note', 'add', 'x'], f, true);
    expect(JSON.parse(r.out)).toEqual({ id: 'cmd-1', state: 'done', index: 3 });
  });

  it('a damaged settings file is an error naming the file', async () => {
    writeFileSync(distributeSettingsFile(dir), '{"v":1,"waitSeconds":-4}');
    const r = await run(['note', 'add', 'x'], fakePort([{ state: 'done' }]));
    expect(r.code).toBe(1);
    expect(r.err).toContain('distribute-settings.json');
  });
});

describe('machine distribute result', () => {
  it('prints the state; failed exits 1', async () => {
    const r1 = await run(['result', 'cmd-1'], fakePort([{ state: 'done', index: 4 }]));
    expect(r1.code).toBe(0);
    expect(r1.out).toContain('done (entry 4)');
    const r2 = await run(['result', 'cmd-1'], fakePort([{ state: 'pending', reason: 'peer off' }]));
    expect(r2.code).toBe(0);
    expect(r2.out).toContain('pending: peer off');
    const r3 = await run(['result', 'cmd-1'], fakePort([{ state: 'failed', reason: 'bad', fix: 'do x' }]));
    expect(r3.code).toBe(1);
    expect(r3.err).toContain('Fix: do x');
  });
  it('needs an id', async () => {
    expect((await run(['result'], fakePort([]))).code).toBe(2);
  });
});

describe('machine distribute note list', () => {
  it('says when there is no note, needs no daemon', async () => {
    const r = await run(['note', 'list'], fakePort([], { daemonRunning: () => false }));
    expect(r.code).toBe(0);
    expect(r.out).toContain('no note');
  });
  it('prints n, text, origin and time, and --json', async () => {
    mkdirSync(join(dir, 'log'), { recursive: true });
    writeFileSync(notesFile(dir), JSON.stringify({ appliedUpTo: 2, notes: [{ n: 1, id: 'abc', text: 'hello', origin: 'uuid-a', at: 1700000000 }] }));
    const r = await run(['note', 'list'], fakePort([]));
    expect(r.out).toMatch(/1\s+hello\s+uuid-a\s+2023-11-14T22:13:20\.000Z/);
    const j = await run(['note', 'list'], fakePort([]), true);
    expect(JSON.parse(j.out).notes[0]).toMatchObject({ n: 1, text: 'hello', origin: 'uuid-a', at: 1700000000 });
  });
});

describe('usage', () => {
  it('unknown verb and unknown note op: exit 2 with the fix', async () => {
    const a = await run(['frob'], fakePort([]));
    expect(a.code).toBe(2);
    expect(a.err).toContain('Fix:');
    expect((await run(['note', 'del', '1'], fakePort([]))).code).toBe(2);
    expect((await run([], fakePort([]))).code).toBe(2);
  });
});
