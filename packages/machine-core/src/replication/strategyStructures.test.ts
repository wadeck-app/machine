import { describe, expect, it } from 'vitest';
import { DagReplica } from './strategyDag.js';
import { WatermarkReplica } from './strategyWatermark.js';
import { makeDoc, uuidOf } from './timelines.js';
import type { StrategyDeps } from './types.js';

// The data structures that distinguish B (per-origin watermark with holes) and C (Merkle DAG of parents).

const T0 = 1_000_000;
const DAY = 86_400;
const O1 = uuidOf('O1');
const O2 = uuidOf('O2');
const X = uuidOf('X');
const R = uuidOf('R');

const deps = (self: string, clock: { t: number }): StrategyDeps => ({
  self,
  deliver: () => 'installed',
  isKnown: () => true,
  now: () => clock.t,
  skew: 30,
  quotas: { perAddressee: 32, total: 256, bytes: 4e6 },
  replaceNewer: false,
  maxDocsPerSync: 32,
});
const doc = (to: string, t: number, salt: string, ttl = 7 * DAY) => makeDoc({ kind: 'aliases', to, issuedAt: t, inner: { serial: 1, content: salt }, salt, ttl });

describe('B: per-origin contiguous watermark with sparse exceptions', () => {
  const clock = { t: T0 };
  const issued = (n: number) => {
    const o = new WatermarkReplica(deps(O1, { t: T0 }));
    return Array.from({ length: n }, (_, i) => o.stamp(doc(X, T0 + i * 10, `d${i}`)));
  };

  it('stamps a counter per origin starting at 1', () => {
    expect(issued(3).map((d) => [d.origin, d.seq])).toEqual([[O1, 1], [O1, 2], [O1, 3]]);
  });

  it('in-order arrival keeps only the watermark', () => {
    const [d1, d2, d3] = issued(3) as [ReturnType<typeof doc>, ReturnType<typeof doc>, ReturnType<typeof doc>];
    const r = new WatermarkReplica(deps(R, clock));
    for (const d of [d1, d2, d3]) r.accept(d);
    expect(r.vector()).toEqual({ [O1]: { wm: 3, exceptions: [] } });
  });

  it('out-of-order arrival keeps an exception until the hole is filled, then compacts', () => {
    const ds = issued(5);
    const r = new WatermarkReplica(deps(R, clock));
    for (const i of [0, 2, 4]) r.accept(ds[i]!);
    expect(r.vector()).toEqual({ [O1]: { wm: 1, exceptions: [3, 5] } });
    r.accept(ds[3]!);
    expect(r.vector()).toEqual({ [O1]: { wm: 1, exceptions: [3, 4, 5] } });
    r.accept(ds[1]!);
    expect(r.vector()).toEqual({ [O1]: { wm: 5, exceptions: [] } });
  });

  it('a hole that can only be an expired document is closed after 30 days plus margin; before that it stays open', () => {
    const ds = issued(3);
    const r = new WatermarkReplica(deps(R, clock));
    r.accept(ds[0]!);
    r.accept(ds[2]!);
    clock.t = T0 + 20 + 30 * DAY + 59;
    r.gc(clock.t);
    expect(r.vector()[O1]).toEqual({ wm: 1, exceptions: [3] });
    clock.t = T0 + 20 + 30 * DAY + 61;
    r.gc(clock.t);
    expect(r.vector()[O1]).toEqual({ wm: 3, exceptions: [] });
    clock.t = T0;
  });

  it('a document with no origin is refused loudly: the strategy cannot know it', () => {
    const r = new WatermarkReplica(deps(R, clock));
    expect(() => r.accept(doc(X, T0, 'plain'))).toThrow(/origin/);
  });

  it('two origins have independent vectors', () => {
    const a = new WatermarkReplica(deps(O1, clock)).stamp(doc(X, T0, 'a'));
    const b = new WatermarkReplica(deps(O2, clock)).stamp(doc(X, T0, 'b'));
    const r = new WatermarkReplica(deps(R, clock));
    r.accept(a);
    r.accept(b);
    expect(Object.keys(r.vector()).sort()).toEqual([O1, O2].sort());
  });
});

describe('C: Merkle DAG of parents', () => {
  const clock = { t: T0 };

  it('a chain has one head; a document whose parents are unknown is a head until its parents arrive', () => {
    const o = new DagReplica(deps(O1, clock));
    const d1 = o.stamp(doc(X, T0, 'd1'));
    const d2 = o.stamp(doc(X, T0 + 1, 'd2'));
    expect(d2.parents).toEqual([d1.id]);
    const r = new DagReplica(deps(R, clock));
    r.accept(d2);
    expect(r.heads()).toEqual([d2.id]);
    r.accept(d1);
    expect(r.heads()).toEqual([d2.id]);
  });

  it('documents signed without seeing each other are concurrent heads; a later document that saw both merges them', () => {
    const d1 = new DagReplica(deps(O1, clock)).stamp(doc(X, T0, 'p1'));
    const d2 = new DagReplica(deps(O2, clock)).stamp(doc(X, T0, 'p2'));
    const r = new DagReplica(deps(R, clock));
    r.accept(d1);
    r.accept(d2);
    expect(r.heads()).toHaveLength(2);
    expect(r.concurrent(d1.id, d2.id)).toBe(true);
    const merged = r.stamp(doc(X, T0 + 5, 'merge'));
    expect(merged.parents).toEqual([d1.id, d2.id].sort());
    expect(r.heads()).toEqual([merged.id]);
    expect(r.concurrent(d1.id, merged.id)).toBe(false);
  });

  it('the addressee ack is a node of the DAG: it becomes the head, the branch is pruned (payload gone, stub kept)', () => {
    const d = new DagReplica(deps(O1, clock)).stamp(doc(X, T0, 'a'));
    const x = new DagReplica(deps(X, clock));
    x.accept(d);
    const ack = x.ownAcks()[0]!;
    expect(ack.parents).toEqual([d.id]);
    const r = new DagReplica(deps(R, clock));
    r.accept(d);
    r.accept(ack);
    expect(r.held()).toEqual([]);
    expect(r.heads()).toHaveLength(1);
    expect(r.knows(d.id)).toBe(true);
  });

  it('a document without parents is refused loudly: the strategy cannot place it', () => {
    const r = new DagReplica(deps(R, clock));
    expect(() => r.accept(doc(X, T0, 'plain'))).toThrow(/parents/);
  });

  it('the heads announce what the peer needs: a peer that holds the heads needs nothing', () => {
    const o = new DagReplica(deps(O1, clock));
    const ds = [0, 1, 2].map((i) => o.stamp(doc(X, T0 + i, `c${i}`)));
    const r = new DagReplica(deps(R, clock));
    for (const d of ds) r.accept(d);
    expect(o.diff(r.summary()).docs).toEqual([]);
    expect(r.diff(new DagReplica(deps(uuidOf('N'), clock)).summary()).docs).toHaveLength(3);
  });
});
