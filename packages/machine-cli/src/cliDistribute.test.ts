import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runDistribute } from './cliDistribute.js';
import type { CommandContext } from './cliTypes.js';
import type { DistributePort, LogResult } from './distributeTypes.js';
import { distributeSettingsFile } from './distributeSettings.js';
import { createOut } from './out.js';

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

async function run(rest: string[], fake: Fake, json = false, passthrough: string[] = []): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const o = createOut({ stdout: (t) => void (out += t), stderr: (t) => void (err += t), detail: () => undefined, logPath: undefined, verbose: false, json });
  const ctx = { args: { json, passthrough }, rest, io: {}, configDir: dir, env: {}, out: o } as unknown as CommandContext;
  const code = await runDistribute(ctx, fake.port);
  return { code, out, err };
}

/** `machine distribute -- <@queue> push x`: the one verb that submits. */
const runCmd = (fake: Fake, json = false): ReturnType<typeof run> => run([], fake, json, ['<@queue>', 'push', 'x']);

describe('machine distribute -- <command> (submit and wait)', () => {
  it('submits, waits and prints done with the entry index (exit 0)', async () => {
    const f = fakePort([{ state: 'pending' }, { state: 'done', index: 7 }]);
    const r = await run([], f, false, ['<@queue>', 'push', 'x']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('done (entry 7)');
    expect(f.submitted).toEqual([{ topic: 'cmd', args: { text: '<@queue> push x' } }]);
    expect(f.clock.ms).toBe(500);
  });

  it('after waitSeconds from the settings file, prints the reason and the check command (exit 0)', async () => {
    writeFileSync(distributeSettingsFile(dir), JSON.stringify({ v: 1, waitSeconds: 2 }));
    const f = fakePort([{ state: 'pending', reason: 'not enough machines reachable' }]);
    const r = await runCmd(f);
    expect(r.code).toBe(0);
    expect(r.out).toContain('not enough machines reachable');
    expect(r.out).toContain('queued as cmd-1; check with: machine distribute result cmd-1');
    expect(f.clock.ms).toBe(2000);
  });

  it('default wait is 20 s', async () => {
    const f = fakePort([{ state: 'pending' }]);
    await runCmd(f);
    expect(f.clock.ms).toBe(20000);
  });

  it('failed prints cause and fix, exit 1', async () => {
    const f = fakePort([{ state: 'failed', reason: 'sender no longer trusted', fix: 'machine list' }]);
    const r = await runCmd(f);
    expect(r.code).toBe(1);
    expect(r.err).toContain('[fail] sender no longer trusted');
    expect(r.err).toContain('Fix: machine list');
  });

  it('daemon not running: loud error naming the fix, nothing submitted', async () => {
    const f = fakePort([{ state: 'done' }], { daemonRunning: () => false });
    const r = await runCmd(f);
    expect(r.code).toBe(1);
    expect(r.err).toContain('daemon is not running');
    expect(r.err).toContain('Fix: machine daemon');
    expect(f.submitted).toEqual([]);
  });

  it('a submit that throws is a failure with the cause and a fix', async () => {
    const f = fakePort([], { submit: async () => { throw new Error('connect ECONNREFUSED'); } });
    const r = await runCmd(f);
    expect(r.code).toBe(1);
    expect(r.err).toContain('ECONNREFUSED');
    expect(r.err).toContain('Fix:');
  });

  it('--json prints one document', async () => {
    const f = fakePort([{ state: 'done', index: 3 }]);
    const r = await runCmd(f, true);
    expect(JSON.parse(r.out)).toEqual({ id: 'cmd-1', state: 'done', index: 3 });
  });

  it('a damaged settings file is an error naming the file', async () => {
    writeFileSync(distributeSettingsFile(dir), '{"v":1,"waitSeconds":-4}');
    const r = await runCmd(fakePort([{ state: 'done' }]));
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

describe('usage', () => {
  it('unknown verb: exit 2 with the fix; no verb and no command: exit 2', async () => {
    const a = await run(['frob'], fakePort([]));
    expect(a.code).toBe(2);
    expect(a.err).toContain('unknown distribute verb');
    expect(a.err).toContain('Fix:');
    expect((await run([], fakePort([]))).code).toBe(2);
  });
});
