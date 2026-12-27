import { describe, expect, it } from 'vitest';
import { Applier, type ApplyHandler } from './apply.js';
import { MemoryApplyStore } from './memoryStores.js';
import { cmd, GENESIS, makeCluster, nextValue, type Cluster } from './testCluster.js';
import { hashSlotValue } from './slotValue.js';
import { signAccepted } from './accepted.js';
import { buildCertificate } from './certificate.js';

// Two cursors (decided, applied), dedupe on proposalId at apply, the `started` record before the handler runs, in-doubt after a crash.

/** Decide `pids` in order at node m1 with a hand-built certificate (the consensus itself is tested in paxos.test.ts). */
async function decideLocally(c: Cluster, pids: string[]) {
  const log = c.node('m1').log;
  for (const pid of pids) {
    const idx = (await log.decidedCursor()) + 1;
    const value = { index: idx, prev: await log.hashBefore(idx), at: GENESIS.at + idx, command: cmd(pid) };
    const ballot = { counter: idx, proposer: 'm1' };
    const accepteds = c.ids.slice(0, 2).map((id) => signAccepted({ slot: idx, ballot, valueHash: hashSlotValue(value), by: id }, c.keys.get(id)!.privateKeyPkcs8));
    const cert = buildCertificate({ slot: idx, ballot, valueHash: hashSlotValue(value), accepteds, votingSet: c.ids, resolveKey: c.resolveKey });
    if (!cert.ok) {
      throw new Error(cert.message);
    }
    await log.decide(idx, cert.certificate, value);
  }
}

const done: ApplyHandler = async () => ({ state: 'done' });

describe('cursors', () => {
  it('decided runs ahead of applied; applying never waits for more decisions and stops at the decided cursor', async () => {
    const c = makeCluster(3);
    await decideLocally(c, ['a', 'b', 'c']);
    const store = new MemoryApplyStore();
    const seen: number[] = [];
    const ap = new Applier({ log: c.node('m1').log, store, handler: async (ctx) => (seen.push(ctx.index), { state: 'done' }), canRerun: true });
    expect(await store.applied()).toBe(0);
    expect(await c.node('m1').log.decidedCursor()).toBe(3);
    expect((await ap.applyNext()).kind).toBe('applied');
    expect(await store.applied()).toBe(1);
    await ap.applyNext();
    await ap.applyNext();
    expect((await ap.applyNext()).kind).toBe('idle');
    expect(seen).toEqual([1, 2, 3]);
  });
});

describe('dedupe on proposalId at apply', () => {
  it('a command decided at two slots runs once; the second is recorded duplicate', async () => {
    const c = makeCluster(3);
    await decideLocally(c, ['p', 'q', 'p']);
    const store = new MemoryApplyStore();
    const ran: string[] = [];
    const ap = new Applier({ log: c.node('m1').log, store, handler: async (ctx) => (ran.push(ctx.proposalId), { state: 'done' }), canRerun: true });
    const steps = [await ap.applyNext(), await ap.applyNext(), await ap.applyNext()];
    expect(ran).toEqual(['p', 'q']);
    expect(steps[2]).toMatchObject({ kind: 'applied', index: 3, record: { state: 'duplicate' } });
    expect(store.indexOutcomes.get(3)?.state).toBe('duplicate');
    expect(await store.applied()).toBe(3);
  });
});

describe('outcomes', () => {
  it('records failed with cause and fix, skipped with a reason, never silent; a throwing handler is failed', async () => {
    const c = makeCluster(3);
    await decideLocally(c, ['a', 'b', 'c']);
    const store = new MemoryApplyStore();
    const outcomes = [
      { state: 'failed', cause: 'disk full', fix: 'free space' },
      { state: 'skipped', reason: 'alias unknown here' },
    ] as const;
    let i = 0;
    const ap = new Applier({
      log: c.node('m1').log,
      store,
      handler: async () => {
        const o = outcomes[i++];
        if (o === undefined) {
          throw new Error('boom');
        }
        return o;
      },
      canRerun: true,
    });
    const r1 = await ap.applyNext();
    const r2 = await ap.applyNext();
    const r3 = await ap.applyNext();
    expect(r1).toMatchObject({ record: { state: 'failed', cause: 'disk full', fix: 'free space' } });
    expect(r2).toMatchObject({ record: { state: 'skipped', reason: 'alias unknown here' } });
    expect(r3).toMatchObject({ record: { state: 'failed' } });
    if (r3.kind === 'applied') {
      expect(r3.record.cause).toContain('boom');
    }
  });
});

describe('crash after started', () => {
  async function crashedStore(c: Cluster) {
    await decideLocally(c, ['a', 'b']);
    const store = new MemoryApplyStore();
    // the process dies after the handler ran, before the final record is written
    store.crashOnSet = (rec) => (rec.state === 'started' ? undefined : new Error('__crash__'));
    const dying = new Applier({ log: c.node('m1').log, store, handler: done, canRerun: true });
    await expect(dying.applyNext()).rejects.toThrow('__crash__');
    store.crashOnSet = undefined;
    expect(store.records.get('a')?.state).toBe('started');
    return store;
  }

  it('a handler that can be called again with the same proposalId is rerun once', async () => {
    const c = makeCluster(3);
    const store = await crashedStore(c);
    const calls: string[] = [];
    const ap = new Applier({ log: c.node('m1').log, store, handler: async (ctx) => (calls.push(ctx.proposalId), { state: 'done' }), canRerun: true });
    expect(await ap.applyNext()).toMatchObject({ kind: 'applied', index: 1 });
    expect(calls).toEqual(['a']);
  });

  it('a handler that cannot dedupe leaves the entry in-doubt and pauses ONLY applying here (the log keeps deciding)', async () => {
    const c = makeCluster(3);
    const store = await crashedStore(c);
    const ap = new Applier({ log: c.node('m1').log, store, handler: done, canRerun: false });
    const r = await ap.applyNext();
    expect(r).toMatchObject({ kind: 'paused', index: 1 });
    if (r.kind === 'paused') {
      expect(r.fix).toMatch(/resolve|human/i);
    }
    expect(store.records.get('a')?.state).toBe('in-doubt');
    expect(await ap.applyNext()).toMatchObject({ kind: 'paused', index: 1 });
    await decideLocally(c, ['z']);
    expect(await c.node('m1').log.decidedCursor()).toBe(3);
    expect(await store.applied()).toBe(0);
  });

  it('a final record with the cursor not yet moved just advances the cursor, the handler is not called', async () => {
    const c = makeCluster(3);
    await decideLocally(c, ['a']);
    const store = new MemoryApplyStore();
    await store.setRecord('a', { index: 1, state: 'done' });
    let called = false;
    const ap = new Applier({ log: c.node('m1').log, store, handler: async () => ((called = true), { state: 'done' }), canRerun: true });
    expect((await ap.applyNext()).kind).toBe('applied');
    expect(called).toBe(false);
    expect(await store.applied()).toBe(1);
  });
});

describe('OrderedLog.decide', () => {
  it('refuses a hole, a wrong prev, a forged certificate, and a second value for a decided slot', async () => {
    const c = makeCluster(3);
    await decideLocally(c, ['a']);
    const log = c.node('m1').log;
    const first = (await log.get(1))!;
    // idempotent for the same value
    await expect(log.decide(1, first.certificate, first.value)).resolves.toBeUndefined();
    // hole
    const v3 = { index: 3, prev: 'x', at: GENESIS.at + 3, command: cmd('c') };
    await expect(log.decide(3, first.certificate, v3)).rejects.toThrow(/slot 2/);
    // a different value for a decided slot is a safety violation, loud
    const other = { ...first.value, command: cmd('other') };
    const ballot = { counter: 7, proposer: 'm1' };
    const acc = c.ids.slice(0, 2).map((id) => signAccepted({ slot: 1, ballot, valueHash: hashSlotValue(other), by: id }, c.keys.get(id)!.privateKeyPkcs8));
    const cert = buildCertificate({ slot: 1, ballot, valueHash: hashSlotValue(other), accepteds: acc, votingSet: c.ids, resolveKey: c.resolveKey });
    if (!cert.ok) {
      throw new Error(cert.message);
    }
    await expect(log.decide(1, cert.certificate, other)).rejects.toThrow(/two values|safety/i);
    // wrong prev
    const bad = { index: 2, prev: 'wrong', at: GENESIS.at + 2, command: cmd('b') };
    const acc2 = c.ids.slice(0, 2).map((id) => signAccepted({ slot: 2, ballot, valueHash: hashSlotValue(bad), by: id }, c.keys.get(id)!.privateKeyPkcs8));
    const cert2 = buildCertificate({ slot: 2, ballot, valueHash: hashSlotValue(bad), accepteds: acc2, votingSet: c.ids, resolveKey: c.resolveKey });
    if (!cert2.ok) {
      throw new Error(cert2.message);
    }
    await expect(log.decide(2, cert2.certificate, bad)).rejects.toThrow(/prev/);
    // forged certificate
    const good = await nextValue(c.node('m1'), GENESIS.at + 2, 'b');
    await expect(log.decide(2, { ...cert2.certificate, valueHash: hashSlotValue(good) }, good)).rejects.toThrow(/certificate/i);
  });
});
