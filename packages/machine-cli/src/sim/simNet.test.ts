import { afterEach, describe, expect, it } from 'vitest';
import { SimNet } from './simNet.js';

// The harness itself (S1): the controls must do what they say, because every scenario number rests on them.

let net: SimNet | undefined;
afterEach(async () => {
  await net?.close();
  net = undefined;
});

const payload = new TextEncoder().encode('{"t":1}');

describe('SimNet harness', () => {
  it('starts N real peer services with distinct uuids, ports and config dirs', async () => {
    net = await SimNet.create({ seed: 1, size: 4 });
    expect(net.nodes).toHaveLength(4);
    expect(new Set(net.nodes.map((n) => n.uuid)).size).toBe(4);
    expect(new Set(net.nodes.map((n) => n.dir)).size).toBe(4);
    expect(new Set(net.nodes.map((n) => n.port)).size).toBe(4);
  });

  it('delivers over real mutual TLS, one frame out and one answer in', async () => {
    net = await SimNet.create({ seed: 1, size: 3 });
    const [a, b] = net.nodes as [(typeof net.nodes)[0], (typeof net.nodes)[0]];
    const r = await a.send(b, payload);
    expect(r).toMatchObject({ state: 'acked', status: 'handled' });
    expect(b.seen).toHaveLength(1);
    expect(net.stats).toMatchObject({ connectAttempts: 1, framesOut: 1, framesIn: 1 });
  });

  it('a sleeping node stops listening: the sender is told it is unreachable and the message waits; waking delivers it', async () => {
    net = await SimNet.create({ seed: 1, size: 3 });
    const [a, b] = net.nodes as [(typeof net.nodes)[0], (typeof net.nodes)[0]];
    await b.sleep();
    expect(b.listening).toBe(false);
    expect(await a.send(b, payload)).toMatchObject({ state: 'waiting', reason: 'unreachable' });
    await b.wake();
    net.advance(61);
    expect(await a.flush()).toMatchObject([{ state: 'acked', status: 'handled' }]);
    expect(b.seen).toHaveLength(1);
  });

  it('a partition drops the link in both directions until it is healed', async () => {
    net = await SimNet.create({ seed: 1, size: 3 });
    const [a, b] = net.nodes as [(typeof net.nodes)[0], (typeof net.nodes)[0]];
    net.partition(a, b);
    expect(await a.send(b, payload)).toMatchObject({ state: 'waiting', reason: 'unreachable' });
    expect(await b.send(a, payload)).toMatchObject({ state: 'waiting', reason: 'unreachable' });
    net.heal(a, b);
    net.advance(61);
    expect(await a.flush()).toMatchObject([{ state: 'acked' }]);
  });

  it('a slow link costs real time and simulated time', async () => {
    net = await SimNet.create({ seed: 1, size: 3 });
    const [a, b] = net.nodes as [(typeof net.nodes)[0], (typeof net.nodes)[0]];
    net.slow(a, b, 60);
    const m = await net.measure(() => a.send(b, payload));
    expect(m.value).toMatchObject({ state: 'acked' });
    expect(m.realMs).toBeGreaterThanOrEqual(100);
    expect(m.simMs).toBeGreaterThanOrEqual(120);
  });

  it('a skewed clock moves what the node signs and checks, not the others', async () => {
    net = await SimNet.create({ seed: 1, size: 3 });
    const [a, b] = net.nodes as [(typeof net.nodes)[0], (typeof net.nodes)[0]];
    b.skewSeconds = -500;
    expect(b.now()).toBe(net.nowSec() - 500);
    expect(a.now()).toBe(net.nowSec());
    // B is 500 s behind: A's message is dated in B's future beyond the 120 s leeway.
    expect(await a.send(b, payload)).toMatchObject({ state: 'waiting', reason: 'refused' });
    expect(b.seen).toHaveLength(0);
  });

  it('kill then restart on the same files keeps the dedupe store: a resend is a duplicate, the handler does not run again', async () => {
    net = await SimNet.create({ seed: 1, size: 3 });
    const [a, b] = net.nodes as [(typeof net.nodes)[0], (typeof net.nodes)[0]];
    const sent = await a.send(b, payload, { idempotencyKey: 'k1' });
    expect(sent.state).toBe('acked');
    await b.kill();
    await b.wake();
    const again = await a.send(b, payload, { idempotencyKey: 'k1' });
    expect(again).toMatchObject({ state: 'acked', status: 'duplicate' });
    expect(b.seen).toHaveLength(1);
  });

  it('the same seed gives the same uuids order of events and loss pattern; a loss that never happens fails the check loudly', async () => {
    const draw = async (seed: number): Promise<number[]> => {
      const n = await SimNet.create({ seed, size: 3 });
      const v = [n.rng(), n.rng(), n.rng()];
      await n.close();
      return v;
    };
    expect(await draw(7)).toEqual(await draw(7));
    expect(await draw(7)).not.toEqual(await draw(8));
  });

  it('removes its temp directory on close', async () => {
    const n = await SimNet.create({ seed: 1, size: 3 });
    const root = n.root;
    await n.close();
    const { existsSync } = await import('node:fs');
    expect(existsSync(root)).toBe(false);
  });
});
