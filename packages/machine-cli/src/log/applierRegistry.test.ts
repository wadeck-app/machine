import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addApplier, checkAppliers, removeApplier, undeliveredTopics } from './applierRegistry.js';
import { ExternalAppliersError, externalAppliersFile, readExternalAppliers } from './externalAppliers.js';
import { noApplierReason } from './logService.js';
import { FileAppliedStore } from './logStores.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-applier-registry-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const exe = process.execPath;
const fileJson = (): Record<string, unknown> => JSON.parse(readFileSync(externalAppliersFile(dir), 'utf8')) as Record<string, unknown>;

describe('addApplier', () => {
  it('creates the file, validates like the loader, and keeps the settings of an existing file', () => {
    addApplier(dir, { topic: 'task', command: exe, args: ['--machine-applier'], timeoutSeconds: 60 });
    expect(readExternalAppliers(dir)).toMatchObject([{ topic: 'task', command: exe, args: ['--machine-applier'], timeoutMs: 60_000 }]);
    writeFileSync(externalAppliersFile(dir), JSON.stringify({ ...fileJson(), defaultTimeoutMs: 5000 }));
    addApplier(dir, { topic: 'flow', command: exe, args: [] });
    expect(fileJson()['defaultTimeoutMs']).toBe(5000);
    expect(readExternalAppliers(dir).map((e) => e.topic).sort()).toEqual(['flow', 'task']);
  });
  it('refuses with the loader message: relative path, missing file, reserved or invalid topic, bad timeout; nothing is written', () => {
    expect(() => addApplier(dir, { topic: 'task', command: 'tool', args: [] })).toThrow(/absolute.*Fix/s);
    expect(() => addApplier(dir, { topic: 'task', command: join(dir, 'nope.exe'), args: [] })).toThrow(/does not exist/);
    expect(() => addApplier(dir, { topic: 'note', command: exe, args: [] })).toThrow(/reserved/);
    expect(() => addApplier(dir, { topic: 'Bad Topic', command: exe, args: [] })).toThrow(/must match/);
    expect(() => addApplier(dir, { topic: 'task', command: exe, args: [], timeoutSeconds: 0 })).toThrow(ExternalAppliersError);
    expect(existsSync(externalAppliersFile(dir))).toBe(false);
  });
  it('refuses a topic that already has an applier, naming the remove command', () => {
    addApplier(dir, { topic: 'task', command: exe, args: [] });
    expect(() => addApplier(dir, { topic: 'task', command: exe, args: ['x'] })).toThrow(/already has an applier.*machine distribute applier remove --topic task/s);
    expect(readExternalAppliers(dir)[0]?.args).toEqual([]);
  });
  it('refuses to edit a file that is not valid, naming it (never replaced)', () => {
    writeFileSync(externalAppliersFile(dir), '{ nope');
    expect(() => addApplier(dir, { topic: 'task', command: exe, args: [] })).toThrow(/log-appliers\.json.*not valid JSON/);
    expect(readFileSync(externalAppliersFile(dir), 'utf8')).toBe('{ nope');
  });
});

describe('removeApplier', () => {
  it('removes one topic and keeps the others', () => {
    addApplier(dir, { topic: 'task', command: exe, args: [] });
    addApplier(dir, { topic: 'flow', command: exe, args: [] });
    removeApplier(dir, 'task');
    expect(readExternalAppliers(dir).map((e) => e.topic)).toEqual(['flow']);
  });
  it('an unknown topic is an error that lists the registered ones', () => {
    addApplier(dir, { topic: 'flow', command: exe, args: [] });
    expect(() => removeApplier(dir, 'task')).toThrow(/no applier.*"task".*flow/s);
  });
});

describe('checkAppliers', () => {
  it('is empty without a file, and an unknown --topic is an error', () => {
    expect(checkAppliers(dir)).toEqual([]);
    expect(() => checkAppliers(dir, 'task')).toThrow(/no applier.*"task"/s);
  });
  it('reports ok, and a failure per topic with cause and fix, without stopping at the first', () => {
    const gone = join(dir, 'gone.exe');
    writeFileSync(gone, 'x');
    addApplier(dir, { topic: 'aaa', command: exe, args: [] });
    addApplier(dir, { topic: 'bbb', command: gone, args: [] });
    rmSync(gone);
    const r = checkAppliers(dir);
    expect(r.map((x) => [x.topic, x.ok])).toEqual([['aaa', true], ['bbb', false]]);
    expect(r[1]).toMatchObject({ ok: false, cause: expect.stringContaining('does not exist') as string, fix: expect.stringContaining('machine distribute applier') as string });
    expect(checkAppliers(dir, 'aaa').map((x) => x.topic)).toEqual(['aaa']);
  });
  it.skipIf(process.platform === 'win32')('reports a file without the execute permission', () => {
    const f = join(dir, 'plain');
    writeFileSync(f, 'x');
    addApplier(dir, { topic: 'aaa', command: f, args: [] });
    chmodSync(f, 0o600);
    expect(checkAppliers(dir)[0]).toMatchObject({ ok: false, cause: expect.stringContaining('not executable') as string });
  });
  it('a broken file is an error naming it, not a silent empty list', () => {
    writeFileSync(externalAppliersFile(dir), '{ nope');
    expect(() => checkAppliers(dir)).toThrow(/log-appliers\.json/);
  });
});

function decide(index: number, proposalId: string, topic: string): void {
  mkdirSync(join(dir, 'log', 'decided'), { recursive: true });
  writeFileSync(join(dir, 'log', 'decided', `${index}.json`), JSON.stringify({ v: 1, entry: { value: { command: { proposalId, topic, args: {} } }, certificate: {} } }));
}

describe('undeliveredTopics', () => {
  it('counts the commands recorded failed for lack of an applier, per topic, minus the topics that have one now', async () => {
    expect(await undeliveredTopics(dir)).toEqual([]);
    decide(1, 'p1', 'task');
    decide(2, 'p2', 'task');
    decide(3, 'p3', 'flow');
    decide(4, 'p4', 'task');
    new FileAppliedStore(dir).write({
      applied: 4,
      results: {
        p1: { index: 1, state: 'failed', reason: noApplierReason('task') },
        p2: { index: 2, state: 'failed', reason: noApplierReason('task') },
        p3: { index: 3, state: 'failed', reason: noApplierReason('flow') },
        // failed for another reason: not counted
        p4: { index: 4, state: 'failed', reason: 'the tool refused' },
      },
    });
    expect(await undeliveredTopics(dir)).toEqual([{ topic: 'flow', count: 1 }, { topic: 'task', count: 2 }]);
    addApplier(dir, { topic: 'task', command: exe, args: [] });
    expect(await undeliveredTopics(dir)).toEqual([{ topic: 'flow', count: 1 }]);
  });
});
