import { describe, expect, it } from 'vitest';
import { hashSlotValue, signCommand, type Json, type SlotValue } from '@wadeck-app/machine-core';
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
