import { describe, expect, it } from 'vitest';
import { awaitProgress, awaitSettled, createAwait, reduceAwait, type AwaitOutcomeBody, type AwaitState } from './awaitAggregate.js';
import { buildOutcomeBody, decodeOutcomeBody } from './awaitOutcomeWire.js';

const settings = { probeMisses: 3, ceilingMs: 1000, maxReasonChars: 200 };
const start = (): AwaitState => createAwait({ id: 'p1', submittedAt: 0, awake: [{ uuid: 'a', name: 'laptop' }], asleep: [], settings });
const body = (over: Partial<Parameters<typeof buildOutcomeBody>[0]>) => buildOutcomeBody({ proposalId: 'p1', index: 3, node: 'a', state: 'done', divergent: false, ...over }, { maxReasonChars: 200 });
const send = (s: AwaitState, b: AwaitOutcomeBody): AwaitState => reduceAwait(s, { kind: 'outcome', node: 'a', body: b });
const machineOf = (s: AwaitState) => {
  const view = awaitProgress(s);
  return view.kind === 'result' ? view.result.machines[0] : undefined;
};

describe('actor states of an awaited call', () => {
  it('blocked travels with its reason, is not final, and the final outcome replaces it', () => {
    const blocked = body({ state: 'blocked', code: 'actor-blocked', reason: 'actor "task": boom' });
    expect(decodeOutcomeBody(blocked, { maxReasonChars: 200 })).toEqual({ ok: true, body: blocked });
    const s = send(start(), blocked);
    expect(machineOf(s)).toMatchObject({ state: 'blocked', code: 'actor-blocked', reason: 'actor "task": boom' });
    expect(awaitSettled(s)).toBeUndefined();
    const done = send(s, body({ code: 'ok' }));
    expect(machineOf(done)).toMatchObject({ state: 'applied' });
    expect(awaitSettled(done)).toBeDefined();
  });

  it('a machine still blocked at the ceiling is reported blocked, not unreachable', () => {
    const s = reduceAwait(send(start(), body({ state: 'blocked', code: 'actor-blocked', reason: 'boom' })), { kind: 'tick', now: 2000 });
    const view = awaitSettled(s);
    expect(view?.kind === 'result' && view.result.machines[0]?.state).toBe('blocked');
  });

  it('blocked names the message that blocks the queue', () => {
    const blocked = body({ state: 'blocked', code: 'actor-blocked', reason: 'boom', blockedOn: 'p0' });
    expect(decodeOutcomeBody(blocked, { maxReasonChars: 200 })).toEqual({ ok: true, body: blocked });
    expect(machineOf(send(start(), blocked))).toMatchObject({ state: 'blocked', blockedOn: 'p0' });
  });

  it('an unavailable actor is its own state, not final, and travels as a blocked body (older builds read it as blocked)', () => {
    const away = body({ state: 'blocked', code: 'actor-blocked', reason: 'no session', blockedOn: 'p1', unavailable: true });
    expect(away).toMatchObject({ state: 'blocked', code: 'actor-blocked', unavailable: true });
    expect(decodeOutcomeBody(away, { maxReasonChars: 200 })).toEqual({ ok: true, body: away });
    const s = send(start(), away);
    expect(machineOf(s)).toMatchObject({ state: 'unavailable', code: 'actor-unavailable', reason: 'no session', blockedOn: 'p1' });
    expect(awaitSettled(s)).toBeUndefined();
  });

  it('a reason cut at the bound says it was cut', () => {
    const cut = body({ kind: 'refused', reason: 'x'.repeat(300) });
    expect(cut.reason).toBe(`${'x'.repeat(197)}...`);
    expect(body({ kind: 'refused', reason: 'x'.repeat(200) }).reason).toBe('x'.repeat(200));
  });

  it('ignored is its own state, with its reason', () => {
    const ignored = body({ kind: 'ignored', code: 'ignored', reason: 'not for me' });
    expect(decodeOutcomeBody(ignored, { maxReasonChars: 200 })).toEqual({ ok: true, body: ignored });
    expect(machineOf(send(start(), ignored))).toMatchObject({ state: 'ignored', reason: 'not for me' });
  });
});
