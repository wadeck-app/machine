import { describe, expect, it } from 'vitest';
import { generateSigningKeyPair, hashSlotValue, signCommand, type Json, type SlotValue } from '@wadeck-app/machine-core';
import { makeTestCluster, waitFor, type TestCluster } from './logTestCluster.js';

// MACH-280: the origin of a command is signed by the origin machine; a voter refuses a command whose origin did not sign it.

/** m3 asks m2 (a voter) to accept `command` at slot 2, after a real command filled slot 1. Returns what m2 holds for slot 2. */
async function accept(c: TestCluster, command: SlotValue['command']): Promise<unknown> {
  const first = (await c.m('m2').stores.decided.get(1))!;
  const value: SlotValue = { index: 2, prev: hashSlotValue(first.value), at: 1_000_000, command };
  const payload = Buffer.from(JSON.stringify({ rid: 'r1', slot: 2, ballot: { counter: 99, proposer: 'm3' }, reached: c.ids, value }));
  await c.m('m2').node.handle('log-accept', 'm3', payload);
  return (await c.m('m2').stores.voter.load(2))?.accepted;
}

describe('origin signature of a command, over the real service', () => {
  it('a voter accepts a command signed by its origin and refuses the same command with another origin or another text', async () => {
    const c = makeTestCluster(3);
    const a = await c.m('m1').node.submit({ topic: 'demo', args: { n: 'A' } });
    await waitFor(() => c.ids.every((i) => c.m(i).node.result(a.id).state === 'done'), 'A done on all');
    const body = { proposalId: 'm1:ok', topic: 'demo', args: { n: 'B' } as Json, origin: 'm1' };
    const sign = (v: typeof body) => signCommand(v, c.keys.get('m1')!.privateKeyPkcs8);

    // forged origin: the command names m2 but carries m1's signature
    expect(await accept(c, { ...sign(body), origin: 'm2' })).toBeUndefined();
    // tampered args under m1's signature
    expect(await accept(c, { ...sign(body), args: { n: 'EVIL' } })).toBeUndefined();
    // unsigned
    const { sig: _sig, ...unsigned } = sign(body);
    expect(await accept(c, unsigned)).toBeUndefined();
    // the control: untouched, relayed by m3 (a proposer other than the origin), accepted
    expect(await accept(c, sign(body))).toMatchObject({ value: { command: { proposalId: 'm1:ok', origin: 'm1' } } });
  });
});

const sleepMs = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('a queued command restored after a restart (MACH-318)', () => {
  /** m1 is alone (the others asleep): its command stays queued in pending.json. */
  async function queued(): Promise<{ c: TestCluster; id: string }> {
    const c = makeTestCluster(3, { startAll: false, settings: { replyTimeoutMs: 20, maxAttempts: 500 } });
    c.sleep('m2');
    c.sleep('m3');
    c.m('m1').node.start();
    const { id } = await c.m('m1').node.submit({ topic: 'demo', args: { n: 'A' } });
    await sleepMs(30);
    return { c, id };
  }

  it('a command without a signature ends failed with the cause and the fix to resubmit, and is not driven again', async () => {
    const { c, id } = await queued();
    const [rec] = c.m('m1').stores.pending.read();
    const { sig: _sig, ...unsigned } = rec!.command;
    c.m('m1').stores.pending.write([{ ...rec!, command: unsigned }]);
    c.restart('m1');
    const r = c.m('m1').node.result(id);
    expect(r.state).toBe('failed');
    expect(r.reason).toContain('no origin signature');
    expect(r.fix).toContain('machine distribute');
    expect(c.m('m1').stores.pending.read()[0]).toMatchObject({ proposalId: id, state: 'failed' });
  });

  it('a command signed by a key that was re-registered since ends failed with the fix to resubmit', async () => {
    const { c, id } = await queued();
    c.keys.set('m1', generateSigningKeyPair());
    c.restart('m1');
    const r = c.m('m1').node.result(id);
    expect(r.state).toBe('failed');
    expect(r.reason).toContain('does not verify');
    expect(r.fix).toContain('machine distribute');
    expect(c.m('m1').stores.pending.read()[0]).toMatchObject({ state: 'failed' });
  });

  it('a command still valid stays pending', async () => {
    const { c, id } = await queued();
    c.restart('m1');
    expect(c.m('m1').node.result(id).state).toBe('pending');
  });
});

describe('a peer that cannot take the message (mixed versions, MACH-318)', () => {
  it('the proposer sees the cause of each peer and the fix to update it, in the reason of the pending command', async () => {
    const c = makeTestCluster(3, { startAll: false, settings: { replyTimeoutMs: 20, maxAttempts: 2 } });
    c.m('m1').node.start();
    // m2 runs an old build: its handler throws on the new messages
    const real = c.m('m2').node.handle.bind(c.m('m2').node);
    c.m('m2').node.handle = async (topic, origin, payload) => {
      if (topic === 'log-prepare' || topic === 'log-accept') {
        throw new Error(`log message "${topic}" is malformed (value): the sender runs an incompatible build; update it with \`machine cli update\``);
      }
      return real(topic, origin, payload);
    };
    c.sleep('m3');
    const { id } = await c.m('m1').node.submit({ topic: 'demo', args: { n: 'A' } });
    await waitFor(() => c.m('m1').node.result(id).state === 'failed', 'failed');
    const r = c.m('m1').node.result(id);
    expect(r.reason).toContain('m2');
    expect(r.reason).toContain('malformed');
    expect(r.reason).toContain('`machine cli update` on m2');
  });
});
