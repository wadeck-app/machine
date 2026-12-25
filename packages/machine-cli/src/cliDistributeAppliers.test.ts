import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runDistribute } from './cliDistribute.js';
import type { CommandContext } from './cliTypes.js';
import type { DistributePort } from './distributeTypes.js';
import { readExternalAppliers } from './log/externalAppliers.js';
import { noApplierReason } from './log/logService.js';
import { FileAppliedStore } from './log/logStores.js';
import { createOut } from './out.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-distribute-appliers-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

// no verb of `applier` touches the daemon: any use of the port is a bug
const port: DistributePort = {
  daemonRunning: () => {
    throw new Error('the daemon port must not be used by the applier verbs');
  },
  submit: () => Promise.reject(new Error('port used')),
  result: () => Promise.reject(new Error('port used')),
  sleep: () => Promise.reject(new Error('port used')),
  nowMs: () => 0,
};
async function run(rest: string[], args: Record<string, unknown> = {}): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const o = createOut({ stdout: (t) => void (out += t), stderr: (t) => void (err += t), detail: () => undefined, logPath: undefined, verbose: false, json: false });
  const ctx = { args: { json: false, applierArgs: [], ...args }, rest, io: {}, configDir: dir, env: {}, out: o } as unknown as CommandContext;
  return { code: await runDistribute(ctx, port), out, err };
}
const exe = process.execPath;

describe('distribute applier add / list / remove', () => {
  it('add registers the topic, list shows it, remove deletes it', async () => {
    const added = await run(['applier', 'add'], { topic: 'task', exec: exe, applierArgs: ['--machine-applier'], timeoutSeconds: '60' });
    expect(added.code).toBe(0);
    expect(readExternalAppliers(dir)).toMatchObject([{ topic: 'task', args: ['--machine-applier'], timeoutMs: 60_000 }]);
    const listed = await run(['applier', 'list']);
    expect(listed.code).toBe(0);
    expect(listed.out).toContain('task');
    expect(listed.out).toContain(exe);
    expect((await run(['applier', 'remove'], { topic: 'task' })).code).toBe(0);
    expect(readExternalAppliers(dir)).toEqual([]);
    expect((await run(['applier', 'list'])).out).toContain('no external applier');
  });
  it('add without --topic or --exec, with a bad timeout, a relative path or a stray word is a usage error (2) and writes nothing', async () => {
    expect((await run(['applier', 'add'], { exec: exe })).code).toBe(2);
    expect((await run(['applier', 'add'], { topic: 'task' })).err).toContain('--exec');
    expect((await run(['applier', 'add'], { topic: 'task', exec: exe, timeoutSeconds: 'x' })).code).toBe(2);
    expect((await run(['applier', 'add'], { topic: 'task', exec: 'tool' })).code).toBe(1);
    expect((await run(['applier', 'add', 'stray'], { topic: 'task', exec: exe })).code).toBe(2);
    expect(readExternalAppliers(dir)).toEqual([]);
  });
  it('an alias form --exec <@name> is refused with the reason, not resolved', async () => {
    const r = await run(['applier', 'add'], { topic: 'task', exec: '<@task-tool>' });
    expect(r.code).toBe(2);
    expect(r.err).toContain('absolute');
  });
  it('remove of an unknown topic fails (1) and names the registered ones', async () => {
    await run(['applier', 'add'], { topic: 'flow', exec: exe });
    const r = await run(['applier', 'remove'], { topic: 'task' });
    expect(r.code).toBe(1);
    expect(r.err).toContain('flow');
  });
  it('an unknown applier verb is a usage error', async () => {
    expect((await run(['applier', 'nope'])).code).toBe(2);
    expect((await run(['applier'])).code).toBe(2);
  });
  it('list warns, per topic, about decided commands that were not applied for lack of an applier', async () => {
    mkdirSync(join(dir, 'log', 'decided'), { recursive: true });
    writeFileSync(join(dir, 'log', 'decided', '1.json'), JSON.stringify({ v: 1, entry: { value: { command: { proposalId: 'p1', topic: 'task', args: {} } }, certificate: {} } }));
    new FileAppliedStore(dir).write({ applied: 1, results: { p1: { index: 1, state: 'failed', reason: noApplierReason('task') } } });
    const r = await run(['applier', 'list']);
    expect(r.code).toBe(0);
    expect(r.out + r.err).toContain('[warn] 1 decided commands of topic task were NOT applied here: no applier');
    expect(r.out + r.err).toContain('Fix: machine distribute applier add --topic task --exec <path>');
  });
});

describe('distribute applier check', () => {
  it('prints ok per topic and exits 0', async () => {
    await run(['applier', 'add'], { topic: 'task', exec: exe });
    const r = await run(['applier', 'check']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/task.*ok/);
  });
  it('exits 1 with [fail] cause and Fix when an executable is gone', async () => {
    const f = join(dir, 'tool.exe');
    writeFileSync(f, 'x');
    await run(['applier', 'add'], { topic: 'task', exec: f });
    rmSync(f);
    const r = await run(['applier', 'check']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/\[fail\].*task.*does not exist.*Fix:/s);
  });
  it('--topic of an unknown topic exits 1; no applier at all says so and exits 0', async () => {
    expect((await run(['applier', 'check'], { topic: 'task' })).code).toBe(1);
    const none = await run(['applier', 'check']);
    expect(none.code).toBe(0);
    expect(none.out).toContain('no external applier');
  });
});
