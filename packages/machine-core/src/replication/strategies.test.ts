import { describe, expect, it } from 'vitest';
import { STRATEGIES, STRATEGY_NAMES as REQUIRED } from './strategies.js';
import { makeDoc, uuidOf } from './timelines.js';
import type { Ack, ReplicaStrategy, SimDoc, StrategyDeps, Summary } from './types.js';

// The same contract, checked on every strategy through the one ReplicaStrategy interface (summary, diff, accept, ack, gc).

const T0 = 1_000_000;
const ORIGIN = uuidOf('O');
const ADDRESSEE = uuidOf('X');
const CARRIER = uuidOf('R');
const OTHER = uuidOf('Y');

const make = (name: string, self: string, clock: { t: number }, deliver: StrategyDeps['deliver'] = () => 'installed'): ReplicaStrategy => {
  const factory = STRATEGIES[name];
  if (factory === undefined) {
    throw new Error(`strategy ${name} is not registered in strategies.ts`);
  }
  return factory({ self, deliver, isKnown: () => true, now: () => clock.t, skew: 30, quotas: { perAddressee: 32, total: 256, bytes: 4 * 1024 * 1024 }, replaceNewer: false, maxDocsPerSync: 32 });
};

/** What `to` must use as the summary of `from` (second round when the strategy has a short first form). */
const view = (from: ReplicaStrategy, to: ReplicaStrategy): Summary => {
  const mine = from.summary();
  const theirs = to.summary();
  return from.refine !== undefined && mine.digest !== undefined && theirs.digest !== undefined && mine.digest !== theirs.digest ? from.refine(mine, theirs) : mine;
};

const issue = (origin: ReplicaStrategy, to: string, t = T0, salt = 's', ttl = 1000): SimDoc => origin.stamp(makeDoc({ kind: 'aliases', to, issuedAt: t, inner: { serial: 1, content: salt }, salt, ttl }));

describe('registry', () => {
  it('registers every strategy under evaluation (a missing one must fail loudly, not be skipped)', () => {
    for (const name of REQUIRED) expect(STRATEGIES[name], `strategy ${name}`).toBeTypeOf('function');
  });
});

describe.each(REQUIRED)('%s: the ReplicaStrategy contract', (name) => {
  it('stores a copy for another addressee once; the same copy again is a duplicate', () => {
    const clock = { t: T0 };
    const d = issue(make(name, ORIGIN, clock), ADDRESSEE);
    const r = make(name, CARRIER, clock);
    expect(r.accept(d).status).toBe('stored');
    expect(r.accept(d).status).toBe('dup');
    expect(r.held().map((x) => x.id)).toEqual([d.id]);
  });

  it('the addressee installs through its applier and signs an ack; the carrier deletes on that ack and never accepts the document again', () => {
    const clock = { t: T0 };
    const d = issue(make(name, ORIGIN, clock), ADDRESSEE);
    const x = make(name, ADDRESSEE, clock);
    expect(x.accept(d)).toMatchObject({ status: 'delivered', outcome: 'installed' });
    const ack = x.ownAcks()[0]!;
    const r = make(name, CARRIER, clock);
    r.accept(d);
    expect(r.accept(ack).status).toBe('ack-applied');
    expect(r.held()).toEqual([]);
    expect(r.accept(d).status).toBe('known');
    expect(r.accept(ack).status).toBe('ack-dup');
    // the addressee itself never installs it twice
    expect(x.accept(d).status).toBe('known');
  });

  it('a forged ack is rejected, counted, and the document is kept', () => {
    const clock = { t: T0 };
    const d = issue(make(name, ORIGIN, clock), ADDRESSEE);
    const r = make(name, CARRIER, clock);
    r.accept(d);
    const forged: Ack = { id: d.id, to: d.to, outcome: 'installed', exp: d.expiresAt, sig: 'forged' };
    expect(r.accept(forged).status).toBe('ack-rejected');
    expect(r.counters.rejectedAcks).toBe(1);
    expect(r.held()).toHaveLength(1);
  });

  it('diff sends exactly what the peer lacks, and nothing once the peer has it', () => {
    const clock = { t: T0 };
    const x = make(name, CARRIER, clock);
    const y = make(name, OTHER, clock);
    const d = issue(make(name, ORIGIN, clock), ADDRESSEE);
    x.accept(d);
    // twoPhase strategies may over-send in `diff`: the receiver then filters by `knows` (offer / want).
    const sent = (a: ReplicaStrategy, b: ReplicaStrategy) => a.diff(view(b, a)).docs.filter((doc) => !(a.twoPhase && b.knows(doc.id)));
    expect(sent(x, y).map((doc) => doc.id)).toEqual([d.id]);
    expect(sent(y, x)).toEqual([]);
    y.accept(d);
    expect(sent(x, y)).toEqual([]);
    expect(sent(y, x)).toEqual([]);
  });

  it('an ack the peer lacks is sent to it', () => {
    const clock = { t: T0 };
    const d = issue(make(name, ORIGIN, clock), ADDRESSEE);
    const x = make(name, ADDRESSEE, clock);
    x.accept(d);
    const r = make(name, CARRIER, clock);
    r.accept(d);
    const out = x.diff(view(r, x));
    expect(out.acks.map((a) => a.id)).toEqual([d.id]);
    for (const a of out.acks) r.accept(a);
    expect(r.held()).toEqual([]);
  });

  it('an unacked copy is kept until expiry plus skew, then collected, and a late arrival is expired (no resurrection)', () => {
    const clock = { t: T0 };
    const d = issue(make(name, ORIGIN, clock), ADDRESSEE, T0, 's', 1000);
    const r = make(name, CARRIER, clock);
    r.accept(d);
    clock.t = T0 + 1000 + 10;
    r.gc(clock.t);
    expect(r.held()).toHaveLength(1);
    clock.t = T0 + 1000 + 31;
    r.gc(clock.t);
    expect(r.held()).toEqual([]);
    expect(r.accept(d).status).toBe('expired');
  });

  it('the knowledge about an acked document is collected after expiry, and the document is still refused afterwards', () => {
    const clock = { t: T0 };
    const d = issue(make(name, ORIGIN, clock), ADDRESSEE, T0, 's', 1000);
    const x = make(name, ADDRESSEE, clock);
    x.accept(d);
    const r = make(name, CARRIER, clock);
    r.accept(x.ownAcks()[0]!);
    const before = r.knowledgeBytes();
    expect(before).toBeGreaterThan(0);
    clock.t = T0 + 1000 + 59;
    r.gc(clock.t);
    expect(r.acked(d.id)).toBe(true);
    clock.t = T0 + 1000 + 61;
    r.gc(clock.t);
    expect(r.acked(d.id)).toBe(false);
    expect(r.accept(d).status).toBe('expired');
    expect(r.held()).toEqual([]);
  });

  it('stamp adds only the fields the strategy needs (a signed-format change when any)', () => {
    const clock = { t: T0 };
    const d = issue(make(name, ORIGIN, clock), ADDRESSEE);
    const extra = { origin: d.origin !== undefined, seq: d.seq !== undefined, parents: d.parents !== undefined };
    const expected = { 'id-set': { origin: false, seq: false, parents: false }, 'id-set+digest': { origin: false, seq: false, parents: false }, watermark: { origin: true, seq: true, parents: false }, dag: { origin: false, seq: false, parents: true } }[name];
    expect(extra).toEqual(expected);
  });

  it('a quota evicts, counts it, and never evicts silently past the bound', () => {
    const clock = { t: T0 };
    const factory = STRATEGIES[name]!;
    const r = factory({ self: CARRIER, deliver: () => 'installed', isKnown: () => true, now: () => clock.t, skew: 30, quotas: { perAddressee: 2, total: 256, bytes: 4e6 }, replaceNewer: false, maxDocsPerSync: 32 });
    const o = make(name, ORIGIN, clock);
    for (let i = 0; i < 4; i++) r.accept(issue(o, ADDRESSEE, T0 + i, `q${i}`));
    expect(r.held()).toHaveLength(2);
    expect(r.counters.evicted).toBe(2);
  });
});
