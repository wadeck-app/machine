import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyActorQueue, reduceActorQueue, type ActorQueueState } from '@wadeck-app/machine-core';
import { actorFile, listActors, readActorState, writeActorState } from './actorStore.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-actorstore-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const queued = (): ActorQueueState =>
  reduceActorQueue(emptyActorQueue('task'), { kind: 'enqueue', message: { id: 'a', index: 3, command: 'task create', stdin: '{}', at: 1, author: 'u', catchup: false } }, { maxAttempts: 1 }).state;

const corrupt = (text: string): void => {
  mkdirSync(join(dir, 'actors'), { recursive: true });
  writeFileSync(actorFile(dir, 'task'), text);
};

describe('actor store', () => {
  it('reads back what it wrote, and lists the actors', () => {
    expect(readActorState(dir, 'task')).toBeUndefined();
    expect(listActors(dir)).toEqual([]);
    writeActorState(dir, queued());
    expect(readActorState(dir, 'task')).toEqual(queued());
    expect(listActors(dir)).toEqual(['task']);
  });

  it.each([
    ['not JSON', () => 'x{'],
    ['unknown key', () => JSON.stringify({ ...queued(), extra: 1 })],
    ['another actor', () => JSON.stringify({ ...queued(), actor: 'other' })],
    ['unknown phase', () => JSON.stringify({ ...queued(), head: { ...queued().head, phase: 'later' } })],
    ['blocked without block', () => JSON.stringify({ ...queued(), head: { ...queued().head, phase: 'blocked' } })],
    ['bad message', () => JSON.stringify({ ...queued(), items: [{ id: 'a' }] })],
    ['slot above lastIndex', () => JSON.stringify({ ...queued(), lastIndex: 1 })],
    ['delivering with an empty queue', () => JSON.stringify({ ...queued(), items: [], head: { ...queued().head, phase: 'delivering' } })],
  ])('refuses a damaged file (%s), naming the path and the fix, and keeps it', (_name, text) => {
    corrupt(text());
    expect(() => readActorState(dir, 'task')).toThrow(actorFile(dir, 'task'));
    expect(() => readActorState(dir, 'task')).toThrow(/move it aside/);
    expect(readFileSync(actorFile(dir, 'task'), 'utf8')).toBe(text());
  });

  it('refuses an actor name that is not a safe file name', () => {
    expect(() => actorFile(dir, '../x')).toThrow(/actor name/);
  });
});
