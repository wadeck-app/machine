import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PolicyBody, Shell } from '@wadeck-app/machine-core';
import type { AppliedCommand } from '../distributeTypes.js';
import { createActorHost, readActorSettings, actorSettingsFile, watchActors } from './actorDaemon.js';
import type { ActorHost } from './actorHost.js';
import { actorsFile, updateActor } from './actorStore.js';
import { cmdApplier } from './cmdApplier.js';
import type { LogNode } from './logService.js';

// A message of the log goes through the applier into the queue, is checked against the signed policy and reaches a real child process.

const SHELL: Shell = process.platform === 'win32' ? 'cmd' : 'sh';
const CHILD = `
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  for (const text of chunk.split('\\n').filter(Boolean)) {
    const line = JSON.parse(text);
    process.stdout.write(JSON.stringify({ v: 1, done: line.id, result: 'applied' }) + '\\n');
  }
});
`;

let dir: string;
let host: ActorHost;
let settled: Array<[string, Parameters<LogNode['settleDeferred']>[1]]>;
let audit: Array<Record<string, unknown>>;
let recorded: string[];
let policy: PolicyBody;

const body = (over: Partial<PolicyBody> = {}): PolicyBody =>
  ({ v: 7, target: 'self', version: 1, baseVersion: 0, adminKeyId: 'k', issuedAt: 0, notBefore: 0, notAfter: 9e9, defaults: [{ shell: SHELL, command: 'task create', actor: 'task' }], peers: {}, ...over }) as unknown as PolicyBody;
const cmd: AppliedCommand = { index: 7, proposalId: 'pid-1', origin: 'peer', proposer: 'peer', self: 'self', at: 100, catchup: false, topic: 'cmd', args: { text: 'task create', actor: 'task' } };
const applier = () =>
  cmdApplier({ configDir: dir, self: { uuid: 'self', name: 'laptop' }, policy: () => policy, policyMode: () => 'admin', usage: { count: () => 0, record: () => undefined }, audit: { write: () => undefined }, now: () => 100, nameOf: (u) => u, isKnownMachine: () => true, idempotent: () => false, actors: host, blobs: { addRef: () => undefined } });
const define = (script: string): void => updateActor(dir, 'task', [process.execPath.replaceAll('\\', '/'), join(dir, script).replaceAll('\\', '/')]);
const until = async (ready: () => boolean): Promise<void> => {
  for (let i = 0; i < 500 && !ready(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(ready()).toBe(true);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-actordaemon-'));
  writeFileSync(join(dir, 'child.cjs'), CHILD);
  settled = [];
  audit = [];
  recorded = [];
  policy = body();
  host = createActorHost({
    configDir: dir,
    self: { name: 'laptop' },
    policy: () => policy,
    policyMode: () => 'admin',
    usage: { count: () => 0, record: (k) => void recorded.push(k) },
    audit: { write: (e) => void audit.push(e) },
    now: () => 100,
    settle: async (id, outcome) => void settled.push([id, outcome]),
    log: () => undefined,
  });
});
afterEach(async () => {
  await host.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe('a message to an actor', () => {
  it('is deferred by the applier, waits blocked for the definition, then is delivered after the wake and counted once', async () => {
    const hint = await applier().apply(cmd);
    expect(hint).toMatchObject({ kind: 'deferred' });
    expect(settled.at(-1)).toMatchObject(['pid-1', { state: 'blocked', reason: expect.stringContaining('machine actor set task -- <program> <args>') }]);
    expect(recorded).toEqual([]);

    define('child.cjs');
    host.wake();
    await until(() => settled.some(([, o]) => o.state === 'done'));
    expect(settled.at(-1)).toEqual(['pid-1', { state: 'done', code: 'ok' }]);
    expect(recorded).toHaveLength(1);
    expect(audit.map((a) => a['event'])).toEqual(['accepted', 'actor-done']);
  });

  it('tells the block to the messages waiting behind the head too, with the id that blocks', async () => {
    await applier().apply(cmd);
    await applier().apply({ ...cmd, index: 8, proposalId: 'pid-2' });
    expect(settled.filter(([id]) => id === 'pid-2').at(-1)).toMatchObject(['pid-2', { state: 'blocked', code: 'actor-blocked', blockedOn: 'pid-1' }]);
  });

  it('a message that no entry allows blocks with the batch-allow fix, said once', async () => {
    policy = body({ defaults: [] });
    define('child.cjs');
    await applier().apply(cmd);
    await until(() => settled.some(([, o]) => o.state === 'blocked'));
    const reason = settled.at(-1)?.[1].reason as string;
    expect(reason.match(/machine batch-allow laptop --manifest <the tool's manifest>/g)).toHaveLength(1);
    expect(reason).not.toMatch(/exact string|admin allow/);
  });

  it('tells an unavailable actor, with its reason unchanged in the text', async () => {
    writeFileSync(join(dir, 'away.cjs'), CHILD.replace("result: 'applied'", "result: 'unavailable', reason: 'no session open'"));
    define('away.cjs');
    await applier().apply(cmd);
    await until(() => settled.some(([, o]) => o.unavailable === true));
    expect(settled.at(-1)).toMatchObject(['pid-1', { state: 'blocked', code: 'actor-blocked', blockedOn: 'pid-1', unavailable: true, reason: expect.stringContaining('no session open') }]);
  });

  it('writes a failure of the actor to the audit log, once, without the text of the actor', async () => {
    writeFileSync(join(dir, 'fail.cjs'), CHILD.replace("result: 'applied'", "result: 'failed', reason: 'secret text'"));
    define('fail.cjs');
    await applier().apply(cmd);
    await until(() => settled.some(([, o]) => o.state === 'blocked'));
    await applier().apply({ ...cmd, index: 8, proposalId: 'pid-2' });
    expect(audit.filter((a) => a['event'] === 'actor-blocked')).toEqual([{ ts: expect.any(String), event: 'actor-blocked', id: 'pid-1', actor: 'task', code: 'failed' }]);
  });

  it('is applied again after a crash: the queue drops a slot it already holds', () => {
    expect(applier().idempotentFor?.(cmd.args)).toBe(true);
    expect(applier().idempotentFor?.({ text: 'task create' })).toBe(false);
  });
});

describe('actors.json', () => {
  it('a damaged file blocks the queue, naming the file and the fix', async () => {
    writeFileSync(actorsFile(dir), '{');
    await applier().apply(cmd);
    expect(settled.at(-1)).toMatchObject(['pid-1', { state: 'blocked', reason: expect.stringContaining('actors.json cannot be used') }]);
  });

  it('a change of the file is noticed, also when the file did not exist', async () => {
    let changes = 0;
    const stop = watchActors(dir, () => void changes++, 20);
    try {
      await new Promise((r) => setTimeout(r, 50));
      define('child.cjs');
      await until(() => changes > 0);
    } finally {
      stop();
    }
  });
});

describe('actor-settings.json', () => {
  it('a damaged file is an error naming the file and the fix', () => {
    writeFileSync(actorSettingsFile(dir), '{"maxAttempts":0}');
    expect(() => readActorSettings(dir)).toThrow(/actor-settings\.json is invalid.*maxAttempts.*Fix:/);
  });
});
