import { describe, expect, it } from 'vitest';
import { ApplyFailure, type ApplyHint, type LogApplier, type LogResult } from './logService.js';
import { makeTestCluster, waitFor } from './logTestCluster.js';

// W2 of awaited-call.md: the outcome kept by the node carries code, exit, durationMs and startedAt (what the applier reported), never invented when it reported nothing.

const detail = { code: 'ok', exit: 0, durationMs: 42, startedAt: '2026-12-27T10:00:00.000Z' };

async function runOne(apply: LogApplier['apply'], topic = 'probe'): Promise<() => LogResult> {
  const c = makeTestCluster(1, { extraAppliers: () => ({ probe: { idempotent: true, apply } }) });
  const { id } = await c.m('m1').node.submit({ topic, args: {} });
  await waitFor(() => c.m('m1').node.result(id).state !== 'pending', 'applied');
  return () => c.m('m1').node.result(id);
}

describe('applied outcome carries the apply detail', () => {
  it('a done hint keeps code, exit, durationMs, startedAt (note stays optional)', async () => {
    const hint: ApplyHint = { kind: 'done', ...detail };
    const result = await runOne(() => hint);
    expect(result()).toEqual({ state: 'done', index: 1, ...detail });
  });
  it('a refused hint keeps the detail and the reason', async () => {
    const result = await runOne(() => ({ kind: 'refused', reason: 'no such task', code: 'refused', exit: 10, durationMs: 3 }));
    expect(result()).toEqual({ state: 'done', kind: 'refused', reason: 'no such task', index: 1, code: 'refused', exit: 10, durationMs: 3 });
  });
  it('an unsupported hint is failed with the detail', async () => {
    const result = await runOne(() => ({ kind: 'unsupported', reason: 'old', fix: 'update', code: 'unsupported', exit: 75 }));
    expect(result()).toMatchObject({ state: 'failed', kind: 'unsupported', code: 'unsupported', exit: 75 });
  });
  it('an ApplyFailure keeps its detail on the failed outcome', async () => {
    const result = await runOne(() => {
      throw new ApplyFailure('killed. Fix: x', { code: 'timeout', durationMs: 30000, startedAt: detail.startedAt });
    });
    expect(result()).toMatchObject({ state: 'failed', code: 'timeout', durationMs: 30000, startedAt: detail.startedAt });
    expect(result().exit).toBeUndefined();
  });
  it('a plain throw is code applier-threw', async () => {
    const result = await runOne(() => {
      throw new Error('boom');
    });
    expect(result()).toMatchObject({ state: 'failed', code: 'applier-threw' });
  });
  it('no applier is code no-applier', async () => {
    const result = await runOne(() => undefined, 'nobody');
    expect(result()).toMatchObject({ state: 'failed', code: 'no-applier' });
  });
  it('an applier that returns nothing leaves no invented detail', async () => {
    const result = await runOne(() => undefined);
    expect(result()).toEqual({ state: 'done', index: 1 });
  });
});
