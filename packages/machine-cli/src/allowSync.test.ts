import { gunzipSync } from 'node:zlib';
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { PolicyBody, PolicyEntry } from '@wadeck-app/machine-core';
import { syncAllowViews } from './allowSync.js';

// D-LOG-14: the sender side. Every registered peer gets the view of what THIS machine allows it, through the app-message outbox (reliable until ack).

const A = '44444444-4444-4444-8444-444444444444';
const B = '55555555-5555-4555-8555-555555555555';
const entry = (command: string): PolicyEntry => ({ shell: 'sh', command }) as PolicyEntry;
const policy = (peers: Record<string, PolicyEntry[]>): PolicyBody => ({ v: 5, target: 'self', version: 3, baseVersion: 2, adminKeyId: 'k', issuedAt: 1, notBefore: 0, notAfter: 9e9, defaults: [], peers }) as unknown as PolicyBody;
const PEERS = [
  { uuid: A, name: 'alpha' },
  { uuid: B, name: 'beta' },
];

function setup(p: PolicyBody | undefined, over: { send?: (to: string, payload: Uint8Array) => Promise<unknown> } = {}) {
  const sent: Array<{ to: string; body: PolicyBody }> = [];
  const logs: string[] = [];
  const run = () =>
    syncAllowViews({
      selfName: 'laptop',
      policy: () => p,
      peers: () => PEERS,
      send: over.send ?? (async (to, payload) => void sent.push({ to, body: JSON.parse(gunzipSync(payload).toString('utf8')) as PolicyBody })),
      log: (l) => void logs.push(l),
    });
  return { sent, logs, run };
}

describe('syncAllowViews', () => {
  it('sends each peer only the list that applies to it, as a policy body', async () => {
    const s = setup(policy({ [A]: [entry('for-alpha')], [B]: [entry('for-beta')] }));
    await s.run();
    expect(s.sent.map((m) => m.to)).toEqual([A, B]);
    expect(s.sent[0]?.body.defaults).toEqual([entry('for-alpha')]);
    expect(s.sent[0]?.body.peers).toEqual({});
    expect(JSON.stringify(s.sent[0]?.body)).not.toContain('for-beta');
    expect(s.sent[0]?.body.version).toBe(3);
  });

  it('sends nothing when this machine holds no policy', async () => {
    const s = setup(undefined);
    await s.run();
    expect(s.sent).toEqual([]);
  });

  it('a long but ordinary list (190 entries, 20 KiB as text) is sent: the wire form is packed', async () => {
    const long = Array.from({ length: 190 }, (_, i) => entry(`command-number-${i} --with --some --flags`));
    const s = setup(policy({ [A]: long }));
    await s.run();
    expect(s.logs).toEqual([]);
    expect(s.sent.map((m) => m.to)).toContain(A);
  });

  it('a view above the payload cap is not sent: a log line names the machine, the size and the fix, the others still go', async () => {
    const big = Array.from({ length: 400 }, (_, i) => entry(`cmd-${randomBytes(24).toString('hex')} --${randomBytes(12).toString('hex')}`));
    const s = setup(policy({ [A]: big, [B]: [entry('small')] }));
    await s.run();
    expect(s.sent.map((m) => m.to)).toEqual([B]);
    expect(s.logs).toHaveLength(1);
    expect(s.logs[0]).toMatch(/^\[warn\] allow-sync: the view for alpha is \d+ bytes, above the 16384 bytes of an app message.*Fix: .*machine allowed laptop/);
  });

  it('a send that throws is logged with the machine and does not stop the others', async () => {
    const calls: string[] = [];
    const s = setup(policy({ [A]: [entry('a')], [B]: [entry('b')] }), {
      send: async (to) => {
        calls.push(to);
        if (to === A) {
          throw new Error('outbox full');
        }
      },
    });
    await s.run();
    expect(calls).toEqual([A, B]);
    expect(s.logs[0]).toMatch(/\[warn\] allow-sync: could not queue the view for alpha \(outbox full\)\. Fix:/);
  });
});
