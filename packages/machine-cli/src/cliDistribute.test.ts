import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DistributePrediction } from '@wadeck-app/machine-core';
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
  submitted: Array<{ text: string; stdin?: string }>;
  /** The revision of every held watch asked. */
  watched: number[];
  released: string[];
  /** The one-shot deadline of the wait: its length, and whether it is still armed. */
  deadline: { ms?: number; armed: boolean };
}

/**
 * `answers`: the state read after each change, the last one repeats. A watch answers at once while another answer is left; after the last one it is held until released,
 * and the deadline fires then (nothing else would end the wait).
 */
function fakePort(answers: LogResult[], over: Partial<DistributePort> = {}): Fake {
  let reads = 0;
  let expire: () => void = () => undefined;
  let answerHeld: () => void = () => undefined;
  const f: Fake = { submitted: [], watched: [], released: [], deadline: { armed: false }, port: undefined as unknown as DistributePort };
  const watched = (revision: number) => ({ ok: true as const, protocol: '1.0.0', id: 'cmd-1', revision, phase: 'applying' as const, final: false, complete: false, machines: [] });
  f.port = {
    daemonRunning: () => true,
    submit: async (_d, cmd) => {
      f.submitted.push(cmd);
      return { ok: true, id: 'cmd-1', daemon: { protocol: '1.0.0', accepts: '>=1.0.0 <2.0.0' } };
    },
    result: async () => answers[Math.min(reads++, answers.length - 1)] as LogResult,
    watch: (_d, _id, revision) => {
      f.watched.push(revision);
      if (reads < answers.length) {
        return Promise.resolve(watched(revision + 1));
      }
      return new Promise((resolve) => {
        answerHeld = () => resolve(watched(revision));
        expire();
      });
    },
    release: async (_d, watcher) => {
      f.released.push(watcher);
      answerHeld();
    },
    after: (ms, run) => {
      f.deadline = { ms, armed: true };
      expire = run;
      return () => void (f.deadline.armed = false);
    },
    precheck: () => ({ refused: [], unknown: [] }),
    status: async () => ({ applied: 0, decided: 0 }),
    acknowledge: async () => undefined,
    actors: async () => [],
    blobStatus: async () => NO_FILES,
    ...over,
  };
  return f;
}

const NO_FILES = { ok: true as const, files: 0, bytes: 0, maxBytes: 209715200, keepDays: 30, waiting: [], lost: [] };

async function run(rest: string[], fake: Fake, json = false, passthrough: string[] = [], flags: { acknowledge?: true; actor?: string; attach?: string[] } = {}): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const o = createOut({ stdout: (t) => void (out += t), stderr: (t) => void (err += t), detail: () => undefined, logPath: undefined, verbose: false, json });
  const ctx = { args: { json, passthrough, ...flags }, rest, io: {}, configDir: dir, env: {}, out: o } as unknown as CommandContext;
  const code = await runDistribute(ctx, fake.port);
  return { code, out, err };
}

/** `machine distribute -- <@queue> push x`: the one verb that submits. */
const runCmd = (fake: Fake, json = false): ReturnType<typeof run> => run([], fake, json, ['<@queue>', 'push', 'x']);

describe('machine distribute -- <command> (submit and wait)', () => {
  it('submits, holds a watch until the change, prints done with the entry index (exit 0)', async () => {
    const f = fakePort([{ state: 'pending' }, { state: 'done', index: 7 }]);
    const r = await run([], f, false, ['<@queue>', 'push', 'x']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('done (entry 7)');
    expect(f.submitted).toEqual([{ text: '<@queue> push x' }]);
    expect(f.watched).toEqual([0]);
    expect(f.released).toEqual([]);
    expect(f.deadline).toEqual({ ms: 20000, armed: false });
  });

  it('after waitSeconds from the settings file, releases the held watch, prints the reason and the check command (exit 0)', async () => {
    writeFileSync(distributeSettingsFile(dir), JSON.stringify({ v: 1, waitSeconds: 2 }));
    const f = fakePort([{ state: 'pending', reason: 'not enough machines reachable' }]);
    const r = await runCmd(f);
    expect(r.code).toBe(0);
    expect(r.out).toContain('not enough machines reachable');
    expect(r.out).toContain('queued as cmd-1; check with: machine distribute result cmd-1');
    expect(f.deadline.ms).toBe(2000);
    expect(f.released).toHaveLength(1);
  });

  it('waitSeconds 0 does not watch', async () => {
    writeFileSync(distributeSettingsFile(dir), JSON.stringify({ v: 1, waitSeconds: 0 }));
    const f = fakePort([{ state: 'pending' }]);
    expect((await runCmd(f)).out).toContain('queued as cmd-1');
    expect(f.watched).toEqual([]);
    expect(f.deadline.ms).toBeUndefined();
  });

  it('a watch that ends final while still pending here prints pending, no further watch', async () => {
    const f = fakePort([{ state: 'pending' }], { watch: async () => ({ ok: true, protocol: '1.0.0', id: 'cmd-1', revision: 2, phase: 'not-decided', final: true, complete: false, machines: [] }) });
    const r = await runCmd(f);
    expect(r.code).toBe(0);
    expect(r.out).toContain('queued as cmd-1');
    expect(f.deadline.armed).toBe(false);
  });

  it('a refused watch is a failure with the id', async () => {
    const f = fakePort([{ state: 'pending' }], { watch: async () => ({ ok: false, code: 'too-many-watchers', message: '64 held requests are already open', fix: 'raise log.awaitMaxWatchers' }) });
    const r = await runCmd(f);
    expect(r.code).toBe(1);
    expect(r.err).toContain('submitted as cmd-1');
    expect(r.err).toContain('64 held requests');
    expect(r.err).toContain('raise log.awaitMaxWatchers');
    expect(f.deadline.armed).toBe(false);
  });

  it('a refused submit prints the cause and the fix of the daemon', async () => {
    const f = fakePort([], { submit: async () => ({ ok: false, code: 'starting', message: 'the log of the daemon is still starting', fix: 'ask again in a moment' }) });
    const r = await runCmd(f);
    expect(r.code).toBe(1);
    expect(r.err).toContain('still starting');
    expect(r.err).toContain('Fix: ask again in a moment');
  });

  it('the removed pollMillis setting is an unknown field', async () => {
    writeFileSync(distributeSettingsFile(dir), JSON.stringify({ v: 1, pollMillis: 500 }));
    const r = await runCmd(fakePort([{ state: 'done' }]));
    expect(r.code).toBe(1);
    expect(r.err).toContain('unknown field "pollMillis"');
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

describe('pre-check before submit (D-LOG-14)', () => {
  const prediction = (p: Partial<DistributePrediction>): DistributePrediction => ({ refused: [], unknown: [], ...p });

  it('refuses before submit when a machine would not allow it: exit 1, every machine and its fix, nothing submitted', async () => {
    const f = fakePort([{ state: 'done' }], {
      precheck: () => prediction({ refused: [{ name: 'beta', cause: 'sh "<@queue> push x" is not allowed', fix: 'machine admin allow beta --shell sh -- <@queue> push x' }, { name: 'delta', cause: 'unknown command alias <@queue> on delta' }] }),
    });
    const r = await runCmd(f);
    expect(r.code).toBe(1);
    expect(f.submitted).toEqual([]);
    expect(r.err).toContain('2 machines would not allow');
    expect(r.err).toContain('beta: sh "<@queue> push x" is not allowed');
    expect(r.err).toContain('delta: unknown command alias <@queue> on delta');
    expect(r.err).toContain('machine admin allow beta --shell sh -- <@queue> push x');
  });

  it('--actor: a machine that would not allow it yet is a warning, the message is submitted', async () => {
    const f = fakePort([{ state: 'done', index: 1 }], { precheck: () => prediction({ refused: [{ name: 'beta', cause: 'not allowed yet', fix: 'machine batch-allow beta --manifest m.json' }] }) });
    const r = await run([], f, false, ['task', 'create'], { actor: 'task' });
    expect(r.code, r.err).toBe(0);
    expect(f.submitted).toHaveLength(1);
    expect(r.err).toContain('[warn]');
    expect(r.err).toContain('beta: not allowed yet');
    expect(r.err).toContain('machine batch-allow beta --manifest m.json');
    expect(r.err).not.toContain('nothing was submitted');
  });

  it('an unknown machine is a warning with the fix and the command is still submitted', async () => {
    const f = fakePort([{ state: 'done', index: 1 }], { precheck: () => prediction({ unknown: ['gamma'] }) });
    const r = await runCmd(f);
    expect(r.code).toBe(0);
    expect(f.submitted).toHaveLength(1);
    expect(r.err).toContain('[warn]');
    expect(r.err).toContain('gamma');
    expect(r.err).toContain('Fix:');
  });

  it('nothing to say: no warning', async () => {
    const f = fakePort([{ state: 'done', index: 1 }]);
    const r = await runCmd(f);
    expect(r.err).toBe('');
  });

  it('a pre-check that cannot read its data fails loudly and submits nothing', async () => {
    const f = fakePort([{ state: 'done' }], {
      precheck: () => {
        throw new Error('C:/x/allow-cache.json is not valid JSON: delete it');
      },
    });
    const r = await runCmd(f);
    expect(r.code).toBe(1);
    expect(f.submitted).toEqual([]);
    expect(r.err).toContain('allow-cache.json');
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
  it('prints code, exit, duration and start time of a done command, in text and in JSON', async () => {
    const d = { code: 'ok', exit: 0, durationMs: 42, startedAt: '2026-12-27T10:00:00.000Z' };
    const r = await run(['result', 'cmd-1'], fakePort([{ state: 'done', index: 4, ...d }]));
    expect(r.out).toContain('code ok, exit 0, 42 ms, started 2026-12-27T10:00:00.000Z');
    const j = await run(['result', 'cmd-1'], fakePort([{ state: 'done', index: 4, ...d }]), true);
    expect(JSON.parse(j.out)).toEqual({ id: 'cmd-1', state: 'done', index: 4, ...d });
  });
  it('prints the detail of a refused and of a failed command', async () => {
    const refused = await run(['result', 'cmd-1'], fakePort([{ state: 'done', kind: 'refused', reason: 'no task', code: 'refused', exit: 10 }]));
    expect(refused.out).toContain('refused by the tool: no task');
    expect(refused.out).toContain('code refused, exit 10');
    const failed = await run(['result', 'cmd-1'], fakePort([{ state: 'failed', reason: 'killed', fix: 'do x', code: 'timeout', durationMs: 30000 }]));
    expect(failed.err).toContain('code timeout, 30000 ms');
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

describe('divergent marker (MACH-283)', () => {
  const marker = { index: 3, cause: 'disk full', fix: 'repair it. Then: machine distribute status --acknowledge' };

  it('result shows the marker as a warning, whatever the state of the command', async () => {
    const r = await run(['result', 'cmd-1'], fakePort([{ state: 'done', index: 4, divergent: marker }]));
    expect(r.code).toBe(0);
    expect(r.err).toContain('[warn] this machine is DIVERGENT since entry 3: disk full');
    expect(r.err).toContain('Fix: repair it');
    const plain = await run(['result', 'cmd-1'], fakePort([{ state: 'done', index: 4 }]));
    expect(plain.err).toBe('');
  });

  it('status: caught up, behind by n, divergent or not', async () => {
    const f = (s: { applied: number; decided: number; divergentSince?: typeof marker }) => fakePort([], { status: async () => s });
    const a = await run(['status'], f({ applied: 5, decided: 5 }));
    expect(a.code).toBe(0);
    expect(a.out).toContain('caught up (entry 5)');
    expect(a.out).toContain('not divergent');
    const b = await run(['status'], f({ applied: 5, decided: 8, divergentSince: marker }));
    expect(b.code).toBe(0);
    expect(b.out).toContain('behind by 3');
    expect(b.err).toContain('DIVERGENT since entry 3: disk full');
    expect(b.err).toContain('Fix: repair it');
    const j = await run(['status'], f({ applied: 5, decided: 8, divergentSince: marker }), true);
    expect(JSON.parse(j.out)).toEqual({ applied: 5, decided: 8, divergentSince: marker });
  });

  it('status prints a short one-line cause (command shortened, inner Fix dropped, bounded) and one single Fix', async () => {
    const long = { index: 18, cause: `the applier of "cmd" threw: "C:\\Program Files\\nodejs\\node.exe C:\\tools\\cmd\\bin\\cmd.js apply --stdin ${'x'.repeat(200)}" failed with exit code 1: [fail] the standard input is empty. Fix: pipe a file ${'y'.repeat(200)}`, fix: 'If the tool state is fine since then (a later command of the tool succeeded): machine distribute status --acknowledge' };
    const r = await run(['status'], fakePort([], { status: async () => ({ applied: 20, decided: 20, divergentSince: long }) }));
    const warn = r.err.split('\n').filter((l) => l.includes('DIVERGENT'));
    expect(warn).toHaveLength(1);
    expect(warn[0]).toContain('DIVERGENT since entry 18: the applier of "cmd" threw: "cmd.js apply" failed with exit code 1: [fail] the standard input is empty');
    expect(warn[0]!.length).toBeLessThan(260);
    expect(r.err.match(/Fix:/g)).toHaveLength(1);
    expect(r.err).toContain('Fix: If the tool state is fine since then (a later command of the tool succeeded): machine distribute status --acknowledge');
    const j = await run(['status'], fakePort([], { status: async () => ({ applied: 20, decided: 20, divergentSince: long }) }), true);
    expect(JSON.parse(j.out).divergentSince.cause).toBe(long.cause);
  });

  it('status shows the newest note of a done command', async () => {
    const r = await run(['status'], fakePort([], { status: async () => ({ applied: 5, decided: 5, lastNote: { index: 4, note: 'slow: "x" took 9 ms' } }) }));
    expect(r.out).toContain('note (entry 4): slow: "x" took 9 ms');
  });

  it('status --acknowledge clears the marker and says what was cleared; nothing to clear is said too', async () => {
    const cleared: unknown[] = [];
    const f = fakePort([], { acknowledge: async () => (cleared.push(1), marker) });
    const r = await run(['status'], f, false, [], { acknowledge: true });
    expect(r.code).toBe(0);
    expect(r.out).toContain('divergent marker (since entry 3) cleared');
    expect(cleared).toHaveLength(1);
    const none = await run(['status'], fakePort([], { acknowledge: async () => undefined }), false, [], { acknowledge: true });
    expect(none.code).toBe(0);
    expect(none.out).toContain('not divergent: nothing to clear');
  });

  it('status lists the actor queues with the commands that unblock them; retry and skip reach the daemon', async () => {
    const asked: unknown[] = [];
    const queue = { actor: 'task', running: false, queued: 2, head: { id: 'p1', attempts: 1 }, phase: 'blocked' as const, block: { code: 'failed' as const, reason: 'boom' } };
    const f = fakePort([], { actors: async (_d, operate) => (asked.push(operate), [queue]) });
    const status = await run(['status'], f);
    expect(status.out).toContain('actor task: 2 queued, head p1 blocked (failed): boom');
    expect(status.out).toContain('machine distribute retry task p1');
    expect(status.out).toContain('machine distribute skip task p1');
    expect((await run(['skip', 'task', 'p1'], f)).code).toBe(0);
    expect(asked.at(-1)).toEqual({ kind: 'skip', actor: 'task', id: 'p1' });
    const bare = await run(['retry', 'task'], f);
    expect(bare.code).toBe(2);
    expect(bare.err).toContain('machine distribute retry <actor> <id>');
  });

  it('--acknowledge belongs to status only; an unreachable daemon is an actionable failure', async () => {
    expect((await run(['result', 'cmd-1'], fakePort([]), false, [], { acknowledge: true })).code).toBe(2);
    const down = await run(['status'], fakePort([], { status: async () => { throw new Error('daemon down'); } }));
    expect(down.code).toBe(1);
    expect(down.err).toContain('daemon down');
    expect(down.err).toContain('Fix:');
  });
});

describe('machine distribute --actor <name> --attach <file>', () => {
  const send = (fake: Fake, flags: { actor?: string; attach: string[] }) => run([], fake, false, ['report'], flags);

  it('submits the files with absolute paths, after asking the daemon for its attachment store', async () => {
    const asked: string[] = [];
    const f = fakePort([{ state: 'done', index: 1 }], { blobStatus: async () => (asked.push('blobStatus'), NO_FILES) });
    const r = await send(f, { actor: 'task', attach: ['notes.txt', join(dir, 'log.bin')] });
    expect(r.code, r.err).toBe(0);
    expect(asked).toEqual(['blobStatus']);
    expect(f.submitted).toEqual([{ text: 'report', actor: 'task', attachments: [{ path: resolve('notes.txt') }, { path: join(dir, 'log.bin') }] }]);
  });

  it('needs --actor: nothing is submitted', async () => {
    const f = fakePort([]);
    const r = await send(f, { attach: ['notes.txt'] });
    expect(r.code).toBe(2);
    expect(r.err).toContain('machine distribute --actor <name> --attach <file> -- <command>');
    expect(f.submitted).toEqual([]);
  });

  it('a daemon without attachments submits nothing: a message never goes without its files', async () => {
    const f = fakePort([], { blobStatus: async () => { throw new Error('the daemon of this machine is older than this CLI and does not know "blobStatus": run `machine cli update`, then restart the daemon.'); } });
    const r = await send(f, { actor: 'task', attach: ['notes.txt'] });
    expect(r.code).toBe(1);
    expect(r.err).toContain('nothing was submitted');
    expect(r.err).toContain('machine cli update');
    expect(f.submitted).toEqual([]);
  });

  it('status shows the messages that wait for files and the ones lost', async () => {
    const f = fakePort([], {
      status: async () => ({ applied: 3, decided: 3, lost: [{ index: 2, id: 'p2', reason: 'no machine holds "a.txt"' }] }),
      actors: async () => [{ actor: 'task', running: false, queued: 1, head: { id: 'p3', attempts: 0 }, phase: 'queued' } as never],
      blobStatus: async () => ({ ...NO_FILES, waiting: [{ id: 'p3', actor: 'task', missing: ['b.txt'] }] }),
    });
    const r = await run(['status'], f);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('waiting for files: p3 (actor task): b.txt');
    expect(r.out).toContain('lost (entry 2) p2: no machine holds "a.txt"');
  });
});
