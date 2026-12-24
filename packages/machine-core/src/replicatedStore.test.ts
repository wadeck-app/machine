import { describe, expect, it } from 'vitest';
import {
  admitTaskWrite,
  canonicalReplicated,
  emptyReplicatedStore,
  forgetOldWrites,
  mergeReplicatedStores,
  parseTaskKey,
  planSync,
  summaryOf,
  writesFor,
  type ReplicatedStore,
  type TaskWrite,
} from './replicatedStore.js';

const NOW = 1_000_000;
const w = (key: string, kind: 'put' | 'remove', at: number, wid: string, extra: Partial<TaskWrite> = {}): TaskWrite => ({ key, kind, at, wid, origin: wid.split(':')[0]!, ...extra });

function* permutations(n: number): Generator<number[]> {
  const a = Array.from({ length: n }, (_, i) => i);
  function* rec(k: number): Generator<number[]> {
    if (k === n) {
      yield [...a];
      return;
    }
    for (let i = k; i < n; i++) {
      [a[k], a[i]] = [a[i]!, a[k]!];
      yield* rec(k + 1);
      [a[k], a[i]] = [a[i]!, a[k]!];
    }
  }
  yield* rec(0);
}

function deliver(writes: readonly TaskWrite[], order: readonly number[], now = NOW): ReplicatedStore {
  let s = emptyReplicatedStore();
  for (const i of order) s = admitTaskWrite(s, writes[i]!, now).state;
  return s;
}

describe('replicatedStore: every arrival order and duplicate gives one state', () => {
  const writes: TaskWrite[] = [
    w('task/t1/spec', 'put', NOW - 50, 'a:1', { payload: { title: 'one' } }),
    w('task/t1/spec', 'put', NOW - 40, 'b:1', { payload: { title: 'two' } }),
    w('task/t1/cancel', 'put', NOW - 30, 'a:2'),
    w('task/t1/cancel', 'remove', NOW - 30, 'b:2'),
    w('task/t2/spec', 'put', NOW - 30, 'c:1', { payload: { title: 'x' } }),
    w('task/t2/spec', 'put', NOW - 30, 'a:3', { payload: { title: 'y' } }),
    w('task/t1/spec', 'put', NOW - 40, 'b:1', { payload: { title: 'two' } }),
  ];

  it('all 5040 orders of 7 writes (one duplicate) end in the same canonical state', () => {
    const finals = new Set<string>();
    for (const order of permutations(writes.length)) finals.add(canonicalReplicated(deliver(writes, order)));
    expect(finals.size).toBe(1);
  });

  it('keeps the greatest (at, restriction first, wid) per key', () => {
    const s = deliver(writes, [0, 1, 2, 3, 4, 5, 6]);
    expect(s.writes.get('task/t1/spec')?.payload?.title).toBe('two');
    // remove wins an exact (at) tie against a put
    expect(s.writes.get('task/t1/cancel')?.kind).toBe('remove');
    // equal at, put against put: greater wid wins
    expect(s.writes.get('task/t2/spec')?.wid).toBe('c:1');
  });

  it('a duplicate is reported as such, a loser as lost', () => {
    const s0 = admitTaskWrite(emptyReplicatedStore(), writes[1]!, NOW).state;
    expect(admitTaskWrite(s0, writes[1]!, NOW).outcome).toBe('duplicate');
    expect(admitTaskWrite(s0, writes[0]!, NOW).outcome).toBe('lost');
  });

  it('merge of two stores equals delivering all writes, in both directions', () => {
    const a = deliver(writes, [0, 2, 4]);
    const b = deliver(writes, [1, 3, 5, 6]);
    const all = canonicalReplicated(deliver(writes, [0, 1, 2, 3, 4, 5, 6]));
    expect(canonicalReplicated(mergeReplicatedStores(a, b))).toBe(all);
    expect(canonicalReplicated(mergeReplicatedStores(b, a))).toBe(all);
  });
});

describe('replicatedStore: admission looks at the write alone', () => {
  it('refuses a status key: status is derived, never stored', () => {
    const r = admitTaskWrite(emptyReplicatedStore(), w('task/t1/status', 'put', NOW, 'a:1'), NOW);
    expect(r.outcome).toBe('refused');
    expect(r.refusal?.reason).toBe('bad-key');
    expect(r.refusal?.fix).toMatch(/derived/);
  });

  it('refuses keys outside the task namespace, malformed ids and non-numeric epochs', () => {
    for (const key of ['policy/x', 'task//spec', 'task/t1/unknown', 'task/t1/result/abc/m', 'task/t1/result/3', 'task/t1/claim/1', 'task/t 1/spec']) {
      expect(admitTaskWrite(emptyReplicatedStore(), w(key, 'put', NOW, 'a:1'), NOW).outcome, key).toBe('refused');
    }
    expect(parseTaskKey('task/t1/claim/3/m-a')).toEqual({ task: 't1', part: 'claim', epoch: 3, worker: 'm-a' });
    expect(parseTaskKey('task/t1/result/3/m-a')).toEqual({ task: 't1', part: 'result', epoch: 3, worker: 'm-a' });
    expect(parseTaskKey('task/t1/spec')).toEqual({ task: 't1', part: 'spec' });
  });

  it('refuses a write dated more than 120 s ahead, naming the clock', () => {
    const r = admitTaskWrite(emptyReplicatedStore(), w('task/t1/spec', 'put', NOW + 121, 'a:1'), NOW);
    expect(r.refusal?.reason).toBe('clock-ahead');
    expect(admitTaskWrite(emptyReplicatedStore(), w('task/t1/spec', 'put', NOW + 120, 'a:1'), NOW).outcome).toBe('won');
  });

  it('refuses a payload above 16 KiB', () => {
    const big = w('task/t1/spec', 'put', NOW, 'a:1', { payload: { blob: 'x'.repeat(16 * 1024) } });
    expect(admitTaskWrite(emptyReplicatedStore(), big, NOW).refusal?.reason).toBe('too-large');
  });

  it('ignores a put older than the 31 day horizon and forgets old tombstones', () => {
    const old = w('task/t1/spec', 'put', NOW - 32 * 86_400, 'a:1');
    expect(admitTaskWrite(emptyReplicatedStore(), old, NOW).outcome).toBe('ignored');
    const s = deliver([w('task/t1/cancel', 'remove', NOW - 100, 'a:1'), w('task/t2/spec', 'put', NOW - 100, 'a:2')], [0, 1]);
    const later = NOW + 32 * 86_400;
    const f = forgetOldWrites(s, later);
    expect(f.writes.has('task/t1/cancel')).toBe(false);
    // a put is never forgotten by the horizon alone: open tasks keep their winners
    expect(f.writes.has('task/t2/spec')).toBe(true);
  });
});

describe('replicatedStore: per-key summary and what to send or ask', () => {
  const a = deliver([w('k/x', 'put', 1, 'a:1')].map((x) => ({ ...x, key: 'task/t1/spec' })), [0]);
  it('equal stores need nothing', () => {
    expect(planSync(summaryOf(a), summaryOf(a))).toEqual({ send: [], ask: [] });
  });

  it('send what the peer lacks or holds older, ask what I lack or hold older', () => {
    const mine = deliver(
      [w('task/t1/spec', 'put', NOW - 10, 'a:1'), w('task/t2/spec', 'put', NOW - 20, 'a:2'), w('task/t3/spec', 'put', NOW - 5, 'a:3')],
      [0, 1, 2],
    );
    const theirs = deliver(
      [w('task/t1/spec', 'put', NOW - 10, 'a:1'), w('task/t2/spec', 'put', NOW - 3, 'b:1'), w('task/t4/spec', 'put', NOW - 1, 'b:2')],
      [0, 1, 2],
    );
    const p = planSync(summaryOf(mine), summaryOf(theirs));
    expect(p.send).toEqual(['task/t3/spec']);
    expect(p.ask).toEqual(['task/t2/spec', 'task/t4/spec']);
    // the exchange makes both sides equal
    const mine2 = mergeReplicatedStores(mine, { writes: new Map(writesFor(theirs, p.ask).map((x) => [x.key, x])) });
    const theirs2 = mergeReplicatedStores(theirs, { writes: new Map(writesFor(mine, p.send).map((x) => [x.key, x])) });
    expect(canonicalReplicated(mine2)).toBe(canonicalReplicated(theirs2));
  });

  it('a tombstone is part of the summary (a removed key is not asked again as missing)', () => {
    const rem = deliver([w('task/t1/cancel', 'remove', NOW - 5, 'a:1')], [0]);
    const none = emptyReplicatedStore();
    expect(planSync(summaryOf(none), summaryOf(rem)).ask).toEqual(['task/t1/cancel']);
    expect(planSync(summaryOf(rem), summaryOf(rem))).toEqual({ send: [], ask: [] });
  });
});
