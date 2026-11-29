import { describe, expect, it } from 'vitest';
import { simulate, type ConnEvent, type MsgEvent, type SimConfig } from './simulator.js';
import { STRATEGIES, STRATEGY_NAMES } from './strategies.js';
import { uuidOf } from './timelines.js';

// Basic behaviour of the simulator and of the baseline strategy (A: full id set + addressee-signed tombstones).

const [A, B, C, H] = ['A', 'B', 'C', 'H'].map(uuidOf) as [string, string, string, string];
const day = 86_400;

const cfg = (o: Partial<SimConfig> = {}): SimConfig => ({
  machines: [A, B, C],
  strategy: STRATEGIES['id-set']!,
  trust: 'none',
  initial: { awake: [A], links: [] },
  ...o,
});
const peerMsg = (t: number, by: string, to: string, subject: string, extra: Partial<MsgEvent> = {}): MsgEvent => ({ t, by, to, kind: 'peer', inner: { subject, serial: 1 }, ...extra });

describe('simulator + id-set strategy', () => {
  it('a document waits at the issuer until the addressee wakes, then installs, and the issuer drops its copy after the signed ack', () => {
    const conn: ConnEvent[] = [{ t: 90, type: 'link', a: A, b: B }, { t: 100, type: 'wake', node: B }];
    const r = simulate(cfg(), conn, [peerMsg(10, A, B, C)]);
    expect(r.nodes[B]?.installed.peers).toEqual({ [C]: 1 });
    expect(r.nodes[A]?.held).toEqual([]);
    expect(r.metrics.syncs).toBeGreaterThan(0);
    expect(r.metrics.docsSent).toBe(1);
  });

  it('a carrier hands the document over, learns the ack, and an old issuer learns it at its next meeting', () => {
    const conn: ConnEvent[] = [
      { t: 1, type: 'wake', node: B },
      { t: 2, type: 'link', a: A, b: B },
      { t: 50, type: 'sleep', node: A },
      { t: 60, type: 'wake', node: C },
      { t: 61, type: 'link', a: B, b: C },
      { t: 200, type: 'sleep', node: C },
      { t: 300, type: 'sleep', node: B },
      { t: 400, type: 'wake', node: A },
      { t: 401, type: 'wake', node: B },
    ];
    const r = simulate(cfg(), conn, [peerMsg(10, A, C, B)]);
    expect(r.nodes[C]?.installed.peers).toEqual({ [B]: 1 });
    // A slept holding its copy and B finished the delivery: A learns the ack at 401 and deletes.
    expect(r.nodes[A]?.held).toEqual([]);
    expect(r.nodes[B]?.held).toEqual([]);
  });

  it('nothing is kept after expiry: held copies and tombstones are collected', () => {
    const conn: ConnEvent[] = [{ t: 1, type: 'wake', node: B }, { t: 2, type: 'link', a: A, b: B }];
    const r = simulate(cfg({ horizon: 3 * day }), conn, [peerMsg(10, A, C, B, { ttl: 1000 })]);
    for (const n of Object.values(r.nodes)) {
      expect(n.held).toEqual([]);
      expect(n.knowledgeBytes).toBe(0);
    }
    expect(r.nodes[C]?.handled).toEqual({});
  });

  it('a forged ack from a hostile peer is rejected and the document is kept', () => {
    const conn: ConnEvent[] = [{ t: 1, type: 'wake', node: H }, { t: 2, type: 'link', a: A, b: H }];
    const r = simulate(cfg({ machines: [A, B, C, H], hostile: { [H]: { forgeAcks: true } } }), conn, [peerMsg(10, A, C, B)]);
    expect(r.nodes[A]?.held).toHaveLength(1);
    expect(r.nodes[A]?.counters.rejectedAcks).toBeGreaterThan(0);
  });

  it('counts a document that reaches the addressee twice as a duplicate delivery, installed once', () => {
    const conn: ConnEvent[] = [{ t: 1, type: 'wake', node: B }, { t: 2, type: 'link', a: A, b: B }];
    const r = simulate(cfg(), conn, [peerMsg(10, A, B, C, { arrivals: [{ t: 20, at: B }, { t: 30, at: B }] })]);
    expect(r.nodes[B]?.installed.peers).toEqual({ [C]: 1 });
    expect(r.metrics.duplicates).toBeGreaterThanOrEqual(2);
  });

  it('an idle synchronisation moves no document and is measured', () => {
    const conn: ConnEvent[] = [{ t: 1, type: 'wake', node: B }, { t: 2, type: 'link', a: A, b: B }];
    const r = simulate(cfg(), conn, [peerMsg(10, A, B, C)]);
    expect(r.metrics.idleSync.docs).toBe(0);
    expect(r.metrics.idleSync.frames).toBeGreaterThanOrEqual(2);
    expect(r.metrics.idleSync.bytes).toBeGreaterThan(0);
  });

  it('the total quota evicts and says so: held never exceeds the quota and evictions are counted', () => {
    const msgs = [1, 2, 3, 4, 5, 6].map((i) => peerMsg(10 + i, A, C, B, { salt: `s${i}` }));
    const r = simulate(cfg({ quotas: { perAddressee: 32, total: 3, bytes: 4 * 1024 * 1024 } }), [], msgs);
    expect(r.nodes[A]?.held.length).toBeLessThanOrEqual(3);
    expect(r.nodes[A]?.counters.evicted).toBe(3);
    expect(r.metrics.maxHeldDocs).toBeLessThanOrEqual(3);
  });

  it('with pinned trust, a link between machines that do not trust each other never synchronises, and says so', () => {
    const conn: ConnEvent[] = [{ t: 1, type: 'wake', node: B }, { t: 2, type: 'link', a: A, b: B }];
    const r = simulate(cfg({ trust: 'pinned', initialTrust: [] }), conn, [peerMsg(10, A, B, C)]);
    expect(r.metrics.syncs).toBe(0);
    expect(r.metrics.refusedLinks).toBeGreaterThan(0);
    expect(r.nodes[B]?.installed.peers).toEqual({});
  });

  it.each(STRATEGY_NAMES)('%s: two carriers at their quota do not swap the same copies forever (found by the busy workload: a strategy that forgets an evicted id never settles)', (name) => {
    const msgs = [1, 2, 3, 4, 5, 6].map((i) => peerMsg(10 + i, i % 2 === 0 ? A : B, C, A, { salt: `s${i}` }));
    const r = simulate(cfg({ strategy: STRATEGIES[name]!, initial: { awake: [A, B], links: [[A, B]] }, quotas: { perAddressee: 2, total: 256, bytes: 4 * 1024 * 1024 } }), [], msgs);
    expect(r.nodes[A]?.held.length).toBeLessThanOrEqual(2);
    expect(r.nodes[B]?.held.length).toBeLessThanOrEqual(2);
    expect(r.metrics.syncs).toBeLessThan(200);
  });

  it('a message issued by a sleeping machine is a loud error of the timeline', () => {
    expect(() => simulate(cfg(), [], [peerMsg(10, B, C, A)])).toThrow(/asleep/);
  });

  it.each(STRATEGY_NAMES)('%s: clocks 50 s apart (within two skews): the machine whose clock is ahead collects and does not take the document back, the other one keeps offering without a loop', (name) => {
    const r = simulate(
      cfg({ strategy: STRATEGIES[name]!, initial: { awake: [A, B], links: [[A, B]] }, clockOffsets: { [A]: -25, [B]: 25 }, periodSeconds: 10, horizon: 1100 }),
      [],
      [peerMsg(100, A, C, B, { ttl: 1000 })],
    );
    expect(r.nodes[B]?.held).toEqual([]);
    expect(r.nodes[A]?.held).toHaveLength(1);
    expect(r.nodes[B]?.counters.droppedUnacked).toBe(0);
  });
});
