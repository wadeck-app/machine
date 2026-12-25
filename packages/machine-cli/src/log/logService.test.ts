import { describe, expect, it } from 'vitest';
import { makeTestCluster, waitFor, type TestCluster } from './logTestCluster.js';

const doneEverywhere = (c: TestCluster, ids: string[], ownerOf: Record<string, string>) => (): boolean => Object.entries(ownerOf).every(([id, owner]) => ids.every((m) => c.m(m).node.result(id).state === 'done') && c.m(owner).node.result(id).state === 'done');
const orderOf = (c: TestCluster, id: string): string[] => c.m(id).applied.map((a) => String((a.args as { n: string }).n));

describe('ordered log service, in-process cluster over a fake network', () => {
  it('3 awake: one command is decided and applied in order on all 3', async () => {
    const c = makeTestCluster(3);
    const a = await c.m('m1').node.submit({ topic: 'demo', args: { n: 'A' } });
    await waitFor(() => c.ids.every((i) => c.m(i).node.result(a.id).state === 'done'), 'A done on all');
    const b = await c.m('m1').node.submit({ topic: 'demo', args: { n: 'B' } });
    await waitFor(() => c.ids.every((i) => c.m(i).node.result(b.id).state === 'done'), 'B done on all');
    for (const i of c.ids) expect(orderOf(c, i)).toEqual(['A', 'B']);
    expect(c.m('m2').applied[0]).toMatchObject({ index: 1, proposalId: a.id, origin: 'm1', self: 'm2', topic: 'demo', args: { n: 'A' } });
    expect(c.m('m1').node.result(a.id)).toEqual({ state: 'done', index: 1 });
  });

  it('2 of 3 awake: still decides with R of 2, the sleeper catches up on wake and applies the missed entries in order', async () => {
    const c = makeTestCluster(3, { startAll: false });
    c.sleep('m3');
    c.m('m1').node.start();
    c.m('m2').node.start();
    const ids: string[] = [];
    for (const n of ['A', 'B', 'C']) ids.push((await c.m('m1').node.submit({ topic: 'demo', args: { n } })).id);
    await waitFor(() => ids.every((id) => c.m('m1').node.result(id).state === 'done' && c.m('m2').node.result(id).state === 'done'), 'A,B,C done on m1 and m2');
    expect(orderOf(c, 'm1')).toEqual(['A', 'B', 'C']);
    expect(orderOf(c, 'm2')).toEqual(['A', 'B', 'C']);
    expect(c.m('m3').applied).toEqual([]);
    // nothing was sent to the sleeper for quorum: only decide messages (outbox) and the start-up fetch
    expect(c.sent.filter((s) => s.to === 'm3' && s.topic !== 'log-decide' && s.topic !== 'log-fetch')).toEqual([]);

    await c.wake('m3');
    await waitFor(() => ids.every((id) => c.m('m3').node.result(id).state === 'done'), 'm3 caught up');
    expect(orderOf(c, 'm3')).toEqual(['A', 'B', 'C']);
    expect(c.m('m3').applied.map((a) => a.index)).toEqual([1, 2, 3]);

    // the woken machine votes and proposes again with all 3 awake
    const d = await c.m('m3').node.submit({ topic: 'demo', args: { n: 'D' } });
    await waitFor(() => c.ids.every((i) => c.m(i).node.result(d.id).state === 'done'), 'D done on all');
    for (const i of c.ids) expect(orderOf(c, i)).toEqual(['A', 'B', 'C', 'D']);
  });

  it('a sleeper that gets the queued decide messages out of order buffers them and fetches the gap', async () => {
    const c = makeTestCluster(3, { startAll: false });
    c.queueForSleepers = true;
    c.sleep('m3');
    c.m('m1').node.start();
    c.m('m2').node.start();
    const ids: string[] = [];
    for (const n of ['A', 'B']) {
      const id = (await c.m('m1').node.submit({ topic: 'demo', args: { n } })).id;
      ids.push(id);
      await waitFor(() => c.m('m1').node.result(id).state === 'done', `${n} done`);
    }
    await c.wake('m3');
    await waitFor(() => ids.every((id) => c.m('m3').node.result(id).state === 'done'), 'm3 caught up');
    expect(orderOf(c, 'm3')).toEqual(['A', 'B']);
  });

  it('two daemons submit at the same moment: both commands are decided, same order on all 3, each applied once (no retry error)', async () => {
    const c = makeTestCluster(3);
    const [a, b] = await Promise.all([c.m('m1').node.submit({ topic: 'demo', args: { n: 'A' } }), c.m('m2').node.submit({ topic: 'demo', args: { n: 'B' } })]);
    await waitFor(() => c.ids.every((i) => c.m(i).node.result(a.id).state === 'done' && c.m(i).node.result(b.id).state === 'done'), 'A and B done on all');
    const first = orderOf(c, 'm1');
    expect([...first].sort()).toEqual(['A', 'B']);
    for (const i of c.ids) expect(orderOf(c, i)).toEqual(first);
    expect(c.m('m1').node.result(a.id).state).toBe('done');
  });

  it('dueling proposers with a seeded backoff: 3 machines x 3 commands at once, one total order, each applied exactly once', async () => {
    const c = makeTestCluster(3, { seeds: [11, 222, 3333] });
    const submitted: Record<string, string> = {};
    await Promise.all(
      c.ids.flatMap((i) =>
        ['x', 'y', 'z'].map(async (k) => {
          const { id } = await c.m(i).node.submit({ topic: 'demo', args: { n: `${i}${k}` } });
          submitted[id] = i;
        }),
      ),
    );
    await waitFor(doneEverywhere(c, c.ids, submitted), 'all 9 done on all', 20_000);
    const first = orderOf(c, 'm1');
    expect(first).toHaveLength(9);
    expect(new Set(first).size).toBe(9);
    for (const i of c.ids) {
      expect(orderOf(c, i)).toEqual(first);
      expect(c.m(i).applied.map((a) => a.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    }
  });

  it('a machine that has not caught up and reaches nobody does not propose: the command stays pending with the reason', async () => {
    const c = makeTestCluster(3, { startAll: false, settings: { replyTimeoutMs: 40, maxAttempts: 3 } });
    c.sleep('m2');
    c.sleep('m3');
    c.m('m1').node.start();
    const { id } = await c.m('m1').node.submit({ topic: 'demo', args: { n: 'A' } });
    await new Promise((r) => setTimeout(r, 30));
    const r = c.m('m1').node.result(id);
    expect(r.state).toBe('pending');
    expect(r.reason).toMatch(/not caught up/);
    await waitFor(() => c.m('m1').node.result(id).state === 'failed', 'failed after the rounds');
    expect(c.m('m1').node.result(id).fix).toMatch(/log\.maxAttempts/);
  });

  it('refuses a command that is too large or a topic that is not valid, naming the fix', async () => {
    const c = makeTestCluster(1);
    await expect(c.m('m1').node.submit({ topic: 'Bad Topic', args: {} })).rejects.toThrow(/must match/);
    await expect(c.m('m1').node.submit({ topic: 'demo', args: 'x'.repeat(7000) })).rejects.toThrow(/log\.maxCommandBytes/);
  });

  it('result of an unknown id is failed with the fix; a command with no applier here is failed on that machine', async () => {
    const c = makeTestCluster(1);
    expect(c.m('m1').node.result('nope')).toMatchObject({ state: 'failed' });
    const { id } = await c.m('m1').node.submit({ topic: 'other', args: {} });
    await waitFor(() => c.m('m1').node.result(id).state === 'failed', 'failed');
    expect(c.m('m1').node.result(id).reason).toMatch(/no applier is registered/);
  });
});
