import { emptyActorQueue, reduceActorQueue, type ActorDeliverGate, type ActorMessage, type ActorQueueEvent, type ActorQueueState, type ActorResult } from './actorQueue.js';

const settings = { maxAttempts: 3 };
const ok: ActorDeliverGate = { ok: true };
const message = (index: number, over: Partial<ActorMessage> = {}): ActorMessage => ({ id: `p${index}`, index, command: 'task create', at: 1000 + index, author: 'machine-a', catchup: false, ...over });

const run = (state: ActorQueueState, ...events: ActorQueueEvent[]): ActorQueueState => events.reduce((s, e) => reduceActorQueue(s, e, settings).state, state);
const step = (state: ActorQueueState, event: ActorQueueEvent) => reduceActorQueue(state, event, settings);
const enqueue = (m: ActorMessage): ActorQueueEvent => ({ kind: 'enqueue', message: m });
const deliver = (wake = false, gate: ActorDeliverGate = ok): ActorQueueEvent => ({ kind: 'deliver', gate, wake });
const done = (id: string, result: ActorResult, reason?: string): ActorQueueEvent => ({ kind: 'line', line: { kind: 'done', id, result, ...(reason !== undefined ? { reason } : {}) } });
const exit: ActorQueueEvent = { kind: 'interrupted', cause: 'exit' };
const queued = (...indexes: number[]) => run(emptyActorQueue('task'), ...indexes.map((i) => enqueue(message(i))));

describe('delivery', () => {
  it('delivers the head with the protocol line and counts the attempt', () => {
    const r = step(run(emptyActorQueue('task'), enqueue(message(1, { stdin: '{"a":1}' }))), deliver());
    expect(r.deliver).toEqual({ v: 1, id: 'p1', index: 1, actor: 'task', command: 'task create', stdin: '{"a":1}', at: 1001, author: 'machine-a', attempt: 1, redelivery: false, catchup: false });
    expect(r.state.head).toMatchObject({ phase: 'delivering', attempts: 1 });
  });

  it('preserves catchup and omits an absent stdin', () => {
    const r = step(run(emptyActorQueue('task'), enqueue(message(1, { catchup: true }))), deliver());
    expect(r.deliver?.catchup).toBe(true);
    expect(r.deliver).not.toHaveProperty('stdin');
  });

  it('is serial: nothing else is delivered while the head is in flight, and an empty queue delivers nothing', () => {
    expect(step(run(queued(1, 2), deliver()), deliver(true)).deliver).toBeUndefined();
    expect(step(emptyActorQueue('task'), deliver(true)).deliver).toBeUndefined();
  });

  it('ignores a slot already enqueued, also after its message is finished (the log apply loop replays after a crash)', () => {
    expect(run(queued(1), enqueue(message(1))).items).toHaveLength(1);
    expect(run(queued(1), deliver(), done('p1', 'applied'), enqueue(message(1))).items).toHaveLength(0);
  });

  it('records the claim of the head', () => {
    expect(run(queued(1), deliver(), { kind: 'line', line: { kind: 'claim', id: 'p1' } }).head.claimed).toBe(true);
  });

  it.each(['applied', 'refused', 'ignored'] as const)('%s removes the head and reports it', (result) => {
    const r = step(run(queued(1, 2), deliver()), done('p1', result, 'why'));
    expect(r.removed).toEqual({ id: 'p1', result, reason: 'why' });
    expect(step(r.state, deliver()).deliver).toMatchObject({ id: 'p2', attempt: 1, redelivery: false });
  });

  it.each([
    ['no delivery in flight', queued(1), done('p1', 'applied')],
    ['another id', run(queued(1, 2), deliver()), done('p2', 'applied')],
  ])('refuses a line with %s', (_name, state, event) => {
    expect(() => step(state, event)).toThrow('not the message in delivery');
  });
});

describe('failure, retry, skip', () => {
  const failed = () => run(queued(1, 2), deliver(), done('p1', 'failed', 'disk full'));

  it('failed blocks the queue with id and reason; a wake does not pass it', () => {
    expect(failed().head).toMatchObject({ phase: 'blocked', block: { code: 'failed', reason: 'disk full' } });
    expect(failed().items[0]?.id).toBe('p1');
    expect(step(failed(), deliver(true)).deliver).toBeUndefined();
  });

  it('retry redelivers the same id flagged', () => {
    const r = step(run(failed(), { kind: 'retry', id: 'p1' }), deliver());
    expect(r.deliver).toMatchObject({ id: 'p1', attempt: 2, redelivery: true });
  });

  it('skip removes the head and the next one flows', () => {
    const r = step(failed(), { kind: 'skip', id: 'p1' });
    expect(r.removed).toEqual({ id: 'p1', result: 'skipped' });
    expect(step(r.state, deliver()).deliver?.id).toBe('p2');
  });

  it.each(['retry', 'skip'] as const)('%s refuses another id, and a head that is not blocked', (kind) => {
    expect(() => step(failed(), { kind, id: 'p2' })).toThrow('p1');
    expect(() => step(run(queued(1), deliver()), { kind, id: 'p1' })).toThrow('in delivery');
    expect(() => step(emptyActorQueue('task'), { kind, id: 'p1' })).toThrow('empty');
  });

  it('bounds the reason an actor sends', () => {
    expect(run(queued(1), deliver(), done('p1', 'failed', 'x'.repeat(2000))).head.block?.reason).toHaveLength(500);
  });
});

describe('interrupted delivery', () => {
  it.each(['exit', 'deadline', 'restart'] as const)('%s before done redelivers the same id flagged', (cause) => {
    const state = run(queued(1), deliver(), { kind: 'interrupted', cause });
    expect(step(state, deliver()).deliver).toMatchObject({ id: 'p1', attempt: 2, redelivery: true });
  });

  it('blocks at the attempts bound; retry gives the full bound again', () => {
    const state = run(queued(1), deliver(), exit, deliver(), exit, deliver(), exit);
    expect(state.head).toMatchObject({ phase: 'blocked', block: { code: 'attempts-exhausted' } });
    expect(state.head.block?.reason).toContain('3');
    const retried = run(state, { kind: 'retry', id: 'p1' }, deliver(), exit);
    expect(retried.head.phase).toBe('queued');
  });

  it('is a no-op when nothing is in flight', () => {
    expect(run(queued(1), exit)).toEqual(queued(1));
  });

  it('survives a restart through JSON: a head claimed before the crash is redelivered flagged', () => {
    const before = run(queued(1), deliver(), { kind: 'line', line: { kind: 'claim', id: 'p1' } });
    const loaded = JSON.parse(JSON.stringify(before)) as ActorQueueState;
    expect(loaded).toEqual(before);
    const r = step(run(loaded, { kind: 'interrupted', cause: 'restart' }), deliver());
    expect(r.deliver).toMatchObject({ id: 'p1', attempt: 2, redelivery: true });
    expect(r.state.head.claimed).toBeUndefined();
  });
});

describe('unavailable', () => {
  const unavailable = () => run(queued(1), deliver(), done('p1', 'unavailable', 'app closed'));

  it('keeps the head, redelivered on a wake only, not flagged', () => {
    expect(unavailable().head).toMatchObject({ phase: 'unavailable', unavailableReason: 'app closed' });
    expect(step(unavailable(), deliver()).deliver).toBeUndefined();
    expect(step(unavailable(), deliver(true)).deliver).toMatchObject({ id: 'p1', attempt: 2, redelivery: false });
  });

  it('does not count against the attempts bound', () => {
    let state = unavailable();
    for (let i = 0; i < 5; i++) state = run(state, deliver(true), done('p1', 'unavailable'));
    expect(run(state, deliver(true), exit).head.phase).toBe('queued');
  });

  it('can be skipped', () => {
    expect(run(unavailable(), { kind: 'skip', id: 'p1' }).items).toHaveLength(0);
  });
});

describe('actor not defined or command not allowed', () => {
  it.each(['actor-undefined', 'not-allowed'] as const)('%s blocks with the reason, then delivers once the gate passes', (code) => {
    const blocked = step(queued(1), deliver(false, { ok: false, code, reason: 'sign it' }));
    expect(blocked.deliver).toBeUndefined();
    expect(blocked.state.head).toMatchObject({ phase: 'blocked', attempts: 0, block: { code, reason: 'sign it' } });
    expect(step(blocked.state, deliver()).deliver).toMatchObject({ id: 'p1', attempt: 1, redelivery: false });
    expect(run(blocked.state, { kind: 'skip', id: 'p1' }).items).toHaveLength(0);
    expect(() => step(blocked.state, { kind: 'retry', id: 'p1' })).toThrow('delivered by itself');
  });

  it('a failed head stays blocked as failed whatever the gate says', () => {
    const state = run(queued(1), deliver(), done('p1', 'failed'), deliver(true, { ok: false, code: 'not-allowed', reason: 'r' }));
    expect(state.head.block?.code).toBe('failed');
  });
});

describe('attachments', () => {
  const attachments = [{ name: 'a.txt', size: 3, sha256: 'a'.repeat(64) }];
  const local = [{ ...attachments[0]!, path: '/cfg/blobs/aaa' }];
  const withFiles = () => run(emptyActorQueue('task'), enqueue(message(1, { attachments })), enqueue(message(2)));

  it('delivers the local path of every file in the line', () => {
    expect(step(withFiles(), deliver(false, { ok: true, attachments: local })).deliver?.attachments).toEqual(local);
  });

  it('refuses to deliver a message with files without their paths', () => {
    expect(() => step(withFiles(), deliver())).toThrow('no local path');
  });

  it('blocks while a file is missing and delivers once the gate passes', () => {
    const blocked = step(withFiles(), deliver(false, { ok: false, code: 'attachments', reason: 'a.txt is missing' }));
    expect(blocked.state.head.block).toEqual({ code: 'attachments', reason: 'a.txt is missing' });
    expect(() => step(blocked.state, { kind: 'retry', id: 'p1' })).toThrow('delivered by itself');
    expect(step(blocked.state, deliver(false, { ok: true, attachments: local })).deliver?.id).toBe('p1');
  });

  it('lost removes the head with its reason, the next one flows', () => {
    const r = step(withFiles(), { kind: 'lost', id: 'p1', reason: 'a.txt is nowhere' });
    expect(r.removed).toEqual({ id: 'p1', result: 'lost', reason: 'a.txt is nowhere', command: 'task create' });
    expect(step(r.state, deliver()).deliver?.id).toBe('p2');
  });

  it('lost never touches another message or one in delivery', () => {
    expect(step(withFiles(), { kind: 'lost', id: 'p2', reason: 'r' }).removed).toBeUndefined();
    const delivering = run(withFiles(), deliver(false, { ok: true, attachments: local }));
    expect(step(delivering, { kind: 'lost', id: 'p1', reason: 'r' }).removed).toBeUndefined();
  });
});

describe('settings', () => {
  it.each([0, 1.5])('refuses maxAttempts %s', (maxAttempts) => {
    expect(() => reduceActorQueue(queued(1), deliver(), { maxAttempts })).toThrow('maxAttempts');
  });
});
