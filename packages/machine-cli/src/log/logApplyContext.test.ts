import { describe, expect, it } from 'vitest';
import type { LogApplier } from './logService.js';
import { makeTestCluster, waitFor } from './logTestCluster.js';

// What the log service gives an applier besides the command (D-LOG-12): the authenticated proposer, the catch-up flag, and the outcome kinds an applier can ask for.

describe('applier context of the ordered log', () => {
  it('proposer is the machine whose ballot decided the slot (authenticated), next to the origin of the command', async () => {
    const c = makeTestCluster(3);
    const a = await c.m('m1').node.submit({ topic: 'demo', args: { n: 'A' } });
    await waitFor(() => c.ids.every((i) => c.m(i).node.result(a.id).state === 'done'), 'A done on all');
    for (const i of c.ids) expect(c.m(i).applied[0]).toMatchObject({ origin: 'm1', proposer: 'm1' });
  });

  it('catchup is false for a live decision and true for the entries a machine fetched after being off', async () => {
    const c = makeTestCluster(3, { startAll: false });
    c.sleep('m3');
    c.m('m1').node.start();
    c.m('m2').node.start();
    const ids: string[] = [];
    for (const n of ['A', 'B', 'C']) ids.push((await c.m('m1').node.submit({ topic: 'demo', args: { n } })).id);
    await waitFor(() => ids.every((id) => c.m('m1').node.result(id).state === 'done' && c.m('m2').node.result(id).state === 'done'), 'A,B,C done on m1 and m2');
    expect(c.m('m1').applied.map((a) => a.catchup)).toEqual([false, false, false]);
    await c.wake('m3');
    await waitFor(() => ids.every((id) => c.m('m3').node.result(id).state === 'done'), 'm3 caught up');
    expect(c.m('m3').applied.map((a) => a.catchup)).toEqual([true, true, true]);
    const d = await c.m('m3').node.submit({ topic: 'demo', args: { n: 'D' } });
    await waitFor(() => c.ids.every((i) => c.m(i).node.result(d.id).state === 'done'), 'D done on all');
    expect(c.m('m3').applied.map((a) => a.catchup)).toEqual([true, true, true, false]);
    expect(c.m('m1').applied[3]?.catchup).toBe(false);
  });

  it('an applier can end a command as refused (done, not a failure) or unsupported (failed, with the fix)', async () => {
    const extra = (): Record<string, LogApplier> => ({
      refuse: { apply: () => ({ kind: 'refused', reason: 'no such task' }) },
      old: { apply: () => ({ kind: 'unsupported', reason: 'needs tool 2', fix: 'update the tool on this machine' }) },
    });
    const c = makeTestCluster(3, { extraAppliers: extra });
    const r = await c.m('m1').node.submit({ topic: 'refuse', args: {} });
    const u = await c.m('m1').node.submit({ topic: 'old', args: {} });
    await waitFor(() => c.ids.every((i) => c.m(i).node.result(u.id).index !== undefined && c.m(i).node.result(r.id).index !== undefined),'both ended on all');
    expect(c.m('m2').node.result(r.id)).toMatchObject({ state: 'done', kind: 'refused', reason: 'no such task', index: 1 });
    expect(c.m('m2').node.result(u.id)).toMatchObject({ state: 'failed', kind: 'unsupported', reason: 'needs tool 2', fix: 'update the tool on this machine', index: 2 });
  });
});
