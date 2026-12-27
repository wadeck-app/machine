import { describe, expect, it } from 'vitest';
import type { LogApplier } from './logService.js';
import { makeTestCluster, waitFor } from './logTestCluster.js';

// Test-only applier: its "effect" is a list of proposal ids, deduplicated on the proposal id as an idempotent tool must be.
const NOTE_TOPIC = 'note';
const testNotes = (): { effects: string[]; applier: LogApplier } => {
  const effects: string[] = [];
  return {
    effects,
    applier: {
      idempotent: true,
      apply: (cmd) => {
        if (!effects.includes(cmd.proposalId)) {
          effects.push(cmd.proposalId);
        }
      },
    },
  };
};

const sleepMs = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Makes the NEXT write of the "done" state (cursor advanced, start record cleared) fail: the effect happened, the cursor did not move. */
function crashBeforeCursor(store: { write: (s: never) => void }, applied: number, die: () => void): void {
  const real = store.write.bind(store);
  let armed = true;
  store.write = (s: { applied: number; started?: unknown }) => {
    if (armed && s.applied === applied && s.started === undefined) {
      armed = false;
      // the process dies here: nothing runs on this service any more
      die();
      throw new Error('injected crash between the effect and the cursor');
    }
    real(s as never);
  };
}

describe('pending proposals survive a daemon restart', () => {
  it('a proposal pending at restart is driven again with the same id and decided once on all machines', async () => {
    const c = makeTestCluster(3, { startAll: false, settings: { replyTimeoutMs: 40, maxAttempts: 200 } });
    c.sleep('m2');
    c.sleep('m3');
    c.m('m1').node.start();
    const { id } = await c.m('m1').node.submit({ topic: 'demo', args: { n: 'A' } });
    await sleepMs(30);
    expect(c.m('m1').stores.pending.read().map((r) => r.proposalId)).toEqual([id]);

    c.restart('m1');
    const after = c.m('m1').node.result(id);
    expect(after.state).toBe('pending');

    await c.wake('m2');
    await c.wake('m3');
    await waitFor(() => c.m('m1').node.result(id).state === 'done' && c.m('m2').node.result(id).state === 'done', 'decided and applied on m1 and m2 after the restart');
    // m3 woke after the probe of m1: it is outside R and gets no decide; it catches up when m1 next contacts it (the daemon calls onPeerContact for that)
    c.m('m3').node.onPeerContact('m1');
    await waitFor(() => c.ids.every((i) => c.m(i).node.result(id).state === 'done'), 'decided and applied on all after the restart');
    for (const i of c.ids) expect(c.m(i).applied.filter((a) => a.proposalId === id)).toHaveLength(1);
    await c.m('m1').node.applyIdle();
    expect(c.m('m1').stores.pending.read()).toEqual([]);
  });

  it('a decided and applied id keeps answering done after a restart', async () => {
    const c = makeTestCluster(3);
    const { id } = await c.m('m1').node.submit({ topic: 'demo', args: { n: 'A' } });
    await waitFor(() => c.ids.every((i) => c.m(i).node.result(id).state === 'done'), 'done');
    c.restart('m1');
    expect(c.m('m1').node.result(id)).toEqual({ state: 'done', index: 1 });
  });

  it('a pending record of a command already decided and applied is a no-op: the applier is not called again', async () => {
    const c = makeTestCluster(3);
    const { id } = await c.m('m1').node.submit({ topic: 'demo', args: { n: 'A' } });
    await waitFor(() => c.ids.every((i) => c.m(i).node.result(id).state === 'done'), 'done');
    const command = (await c.m('m1').stores.decided.get(1))!.value.command;
    // the crash happened between the applied write and the removal of the pending record
    c.m('m1').stores.pending.write([{ proposalId: id, command, state: 'pending', attempts: 1 }]);
    c.restart('m1');
    await sleepMs(50);
    await c.m('m1').node.applyIdle();
    expect(c.m('m1').node.result(id)).toEqual({ state: 'done', index: 1 });
    expect(c.m('m1').applied.filter((a) => a.proposalId === id)).toHaveLength(1);
    expect(c.m('m1').stores.pending.read()).toEqual([]);
  });

  it('a command decided elsewhere while this machine was down is a duplicate here: applied once', async () => {
    const c = makeTestCluster(3, { startAll: false });
    c.m('m2').node.start();
    c.m('m3').node.start();
    const { id } = await c.m('m2').node.submit({ topic: 'demo', args: { n: 'A' } });
    await waitFor(() => c.m('m2').node.result(id).state === 'done', 'decided by m2 and m3');
    const command = (await c.m('m2').stores.decided.get(1))!.value.command;
    // m1 had proposed the very same command (same proposalId) before it went down
    c.m('m1').stores.pending.write([{ proposalId: id, command, state: 'pending', attempts: 1 }]);
    c.restart('m1');
    await waitFor(() => c.m('m1').node.result(id).state === 'done', 'm1 done');
    for (const i of c.ids) expect(c.m(i).applied.filter((a) => a.proposalId === id)).toHaveLength(1);
    expect(c.m('m1').node.result(id).index).toBe(1);
  });

  it('a failed proposal (rounds exhausted) still answers failed after a restart and is not driven again', async () => {
    const c = makeTestCluster(3, { startAll: false, settings: { replyTimeoutMs: 20, maxAttempts: 2 } });
    c.sleep('m2');
    c.sleep('m3');
    c.m('m1').node.start();
    const { id } = await c.m('m1').node.submit({ topic: 'demo', args: { n: 'A' } });
    await waitFor(() => c.m('m1').node.result(id).state === 'failed', 'failed');
    c.restart('m1');
    const r = c.m('m1').node.result(id);
    expect(r.state).toBe('failed');
    expect(r.fix).toMatch(/log\.maxAttempts/);
  });

  it('the history of results is bounded by log.resultHistory (the oldest ids are forgotten, the newest stay)', async () => {
    const c = makeTestCluster(1, { settings: { resultHistory: 2 } });
    const ids: string[] = [];
    for (const n of ['A', 'B', 'C', 'D']) {
      const { id } = await c.m('m1').node.submit({ topic: 'demo', args: { n } });
      ids.push(id);
      await waitFor(() => c.m('m1').node.result(id).state === 'done', `${n} done`);
    }
    c.restart('m1');
    expect(c.m('m1').node.result(ids[3]!)).toMatchObject({ state: 'done', index: 4 });
    expect(c.m('m1').node.result(ids[2]!)).toMatchObject({ state: 'done', index: 3 });
    expect(c.m('m1').node.result(ids[0]!).state).toBe('failed');
    expect(c.m('m1').node.result(ids[0]!).reason).toMatch(/log\.resultHistory/);
  });
});

describe('the applier crash window', () => {
  const noteCluster = (calls: { n: number }, notes: ReturnType<typeof testNotes>) =>
    makeTestCluster(1, {
      extraAppliers: () => ({ [NOTE_TOPIC]: { idempotent: notes.applier.idempotent, apply: (cmd) => (calls.n++, notes.applier.apply(cmd)) } satisfies LogApplier }),
    });

  it('a crash between the effect and the cursor calls an idempotent applier again, logs the retry, and the state stays correct', async () => {
    const calls = { n: 0 };
    const notes = testNotes();
    const c = noteCluster(calls, notes);
    crashBeforeCursor(c.m('m1').appliedStore as never, 1, () => c.m('m1').node.stop());
    const { id } = await c.m('m1').node.submit({ topic: NOTE_TOPIC, args: { op: 'add', text: 'hello' } });
    await waitFor(() => calls.n === 1, 'the effect happened');
    await c.m('m1').node.applyIdle();
    expect(c.m('m1').appliedStore.read()).toMatchObject({ applied: 0, started: { index: 1, topic: NOTE_TOPIC } });
    expect(notes.effects).toHaveLength(1);

    c.restart('m1');
    await waitFor(() => c.m('m1').node.result(id).state === 'done', 'done after the restart');
    expect(calls.n).toBe(2);
    expect(notes.effects).toHaveLength(1);
    expect(c.logs.some((l) => l.includes(`log.apply.retry index=1 topic=${NOTE_TOPIC}`))).toBe(true);
    expect(c.m('m1').appliedStore.read().started).toBeUndefined();
    expect(c.m('m1').appliedStore.read().applied).toBe(1);
  });

  it('an applier that is not declared idempotent is NOT called again: the command is failed with the cause and the fix, later commands go on', async () => {
    let calls = 0;
    const c = makeTestCluster(1, { extraAppliers: () => ({ once: { apply: () => void calls++ } }) });
    crashBeforeCursor(c.m('m1').appliedStore as never, 1, () => c.m('m1').node.stop());
    const first = await c.m('m1').node.submit({ topic: 'once', args: null });
    await waitFor(() => calls === 1, 'the effect happened');
    await c.m('m1').node.applyIdle();

    c.restart('m1');
    await waitFor(() => c.m('m1').node.result(first.id).state === 'failed', 'failed, in doubt');
    expect(calls).toBe(1);
    const r = c.m('m1').node.result(first.id);
    expect(r.reason).toMatch(/not declared idempotent/);
    expect(r.fix).toBeTruthy();
    expect(c.logs.some((l) => l.includes('log.apply.retry index=1 topic=once') && /not retried/.test(l))).toBe(true);

    const next = await c.m('m1').node.submit({ topic: 'demo', args: { n: 'B' } });
    await waitFor(() => c.m('m1').node.result(next.id).state === 'done', 'later command applied');
  });

  it('an applier that throws keeps the loud failure record, clears the start record and does not block later indexes', async () => {
    const c = makeTestCluster(1, {
      extraAppliers: () => ({
        boom: {
          idempotent: true,
          apply: () => {
            throw new Error('disk full');
          },
        },
      }),
    });
    const bad = await c.m('m1').node.submit({ topic: 'boom', args: null });
    await waitFor(() => c.m('m1').node.result(bad.id).state === 'failed', 'the throwing command is recorded failed');
    const good = await c.m('m1').node.submit({ topic: 'demo', args: { n: 'B' } });
    await waitFor(() => c.m('m1').node.result(good.id).state === 'done', 'later command applied');
    expect(c.m('m1').node.result(bad.id)).toMatchObject({ state: 'failed', index: 1 });
    expect(c.m('m1').node.result(bad.id).reason).toMatch(/disk full/);
    expect(c.m('m1').appliedStore.read().started).toBeUndefined();
    c.restart('m1');
    expect(c.m('m1').node.result(bad.id).state).toBe('failed');
  });
});
