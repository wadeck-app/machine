import { expect, it } from 'vitest';
import { simulate } from './simulator.js';
import { STRATEGIES } from './strategies.js';
import { uuidOf } from './timelines.js';

// The ack an addressee signs during a session travels back in that same session (no confirmation round).
it('one productive synchronisation hands the document over and returns the ack: the sender holds nothing afterwards', () => {
  const [A, B] = ['A', 'B'].map(uuidOf) as [string, string];
  const r = simulate(
    { machines: [A, B], strategy: STRATEGIES['id-set']!, trust: 'none', initial: { awake: [A], links: [[A, B]] } },
    [{ t: 100, type: 'wake', node: B }],
    [{ t: 10, by: A, to: B, kind: 'peer', inner: { subject: uuidOf('Z'), serial: 1 } }],
  );
  expect(r.nodes[A]?.held).toEqual([]);
  expect(r.metrics.syncs).toBe(1);
  expect(r.metrics.acksSent).toBe(1);
});
