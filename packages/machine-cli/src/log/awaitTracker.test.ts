import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AwaitOutcomeBody, Json } from '@wadeck-app/machine-core';
import { AwaitTracker, FileAwaitStore, MemoryAwaitStore, type AwaitStore } from './awaitTracker.js';
import { DEFAULT_LOG_SETTINGS, logSettingsFile, readLogSettings } from './logSettings.js';
import { logDir } from './logStores.js';

const base = resolve(__dirname, '../../../../.claude/tmp/log-daemon');
let dir: string;
beforeEach(() => {
  mkdirSync(base, { recursive: true });
  dir = mkdtempSync(join(base, 'await-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const SELF = { uuid: 'self', name: 'self' };
const B = { uuid: 'b', name: 'b' };
const C = { uuid: 'c', name: 'c' };
const SLEEPER = { uuid: 's', name: 's' };
const settings = { ...DEFAULT_LOG_SETTINGS, awaitProbeIntervalMs: 5000, awaitProbeMisses: 3, awaitCeilingSeconds: 60, resultHistory: 2 };

const body = (over: Partial<AwaitOutcomeBody> = {}): AwaitOutcomeBody => ({ v: 1, proposalId: 'p1', index: 4, state: 'done', code: 'ok', exit: 0, divergent: false, ...over });

function make(store: AwaitStore = new MemoryAwaitStore()) {
  const clock = { now: 1_000_000 };
  const probed: string[] = [];
  const answers: Record<string, boolean> = {};
  const audit: Record<string, Json>[] = [];
  const tracker = new AwaitTracker({
    store,
    settings,
    now: () => clock.now,
    self: 'self',
    probe: async (uuid) => {
      probed.push(uuid);
      return answers[uuid] ?? false;
    },
    audit: (r) => audit.push(r),
  });
  return { tracker, clock, probed, answers, audit, store };
}

const states = (t: AwaitTracker, id = 'p1') => Object.fromEntries((t.read(id)!.view as { result: { machines: { uuid: string; state: string; code: string }[] } }).result.machines.map((m) => [m.uuid, `${m.state}/${m.code}`]));

describe('AwaitTracker: outcomes', () => {
  it('settles when every awake machine reported; the sleeper is pending and never awaited', () => {
    const { tracker } = make();
    tracker.start({ id: 'p1', awake: [SELF, B], asleep: [SLEEPER] });
    tracker.decided('p1', 4);
    tracker.receiveOutcome('self', body());
    expect(tracker.read('p1')!.settled).toBe(false);
    tracker.receiveOutcome('b', body({ state: 'failed', kind: 'refused', code: 'refused', exit: 10 }));
    const r = tracker.read('p1')!;
    expect(r.settled).toBe(true);
    expect(states(tracker)).toEqual({ self: 'applied/ok', b: 'refused/refused', s: 'pending-delivered-on-wake/asleep' });
  });

  it('accepts an outcome that arrives before the decision (the index comes with it)', () => {
    const { tracker } = make();
    tracker.start({ id: 'p1', awake: [SELF, B], asleep: [] });
    tracker.receiveOutcome('b', body({ index: 9 }));
    tracker.receiveOutcome('self', body({ index: 9 }));
    expect(tracker.read('p1')!.settled).toBe(true);
  });

  it('dedupes the same outcome silently and audits a different second one as log.outcome.conflict', () => {
    const { tracker, audit } = make();
    tracker.start({ id: 'p1', awake: [SELF, B], asleep: [] });
    tracker.receiveOutcome('b', body());
    tracker.receiveOutcome('b', body());
    expect(audit).toEqual([]);
    tracker.receiveOutcome('b', body({ state: 'failed', code: 'exit-nonzero', exit: 1 }));
    expect(audit.map((a) => a['event'])).toEqual(['log.outcome.conflict']);
    expect(audit[0]).toMatchObject({ node: 'b', proposalId: 'p1' });
    expect(JSON.stringify(audit)).not.toContain('exit-nonzero');
    expect(states(tracker)['b']).toBe('applied/ok');
  });

  it('an outcome for an unknown await or from a node outside the frozen set is audited and ignored, never thrown', () => {
    const { tracker, audit } = make();
    tracker.start({ id: 'p1', awake: [SELF], asleep: [] });
    tracker.receiveOutcome('b', body({ proposalId: 'nope' }));
    tracker.receiveOutcome('zzz', body());
    expect(audit.map((a) => [a['event'], a['cause']])).toEqual([
      ['log.outcome.rejected', 'unknown-await'],
      ['log.outcome.rejected', 'not-in-frozen-set'],
    ]);
    expect(tracker.read('p1')!.settled).toBe(false);
  });

  it('a late outcome of a sleeper is stored and shown by read, the settled call is unchanged', () => {
    const { tracker } = make();
    tracker.start({ id: 'p1', awake: [SELF], asleep: [SLEEPER] });
    tracker.receiveOutcome('self', body());
    tracker.receiveOutcome('s', body());
    expect(states(tracker)['s']).toBe('applied/ok');
  });
});

describe('AwaitTracker: probes and ceiling', () => {
  it('never probes self, and waits one interval after the decision before the first probe', async () => {
    const { tracker, clock, probed, answers } = make();
    answers['b'] = true;
    tracker.start({ id: 'p1', awake: [SELF, B], asleep: [SLEEPER] });
    await tracker.step();
    expect(probed).toEqual([]);
    tracker.decided('p1', 4);
    await tracker.step();
    clock.now += 4999;
    await tracker.step();
    expect(probed).toEqual([]);
    clock.now += 1;
    await tracker.step();
    expect(probed).toEqual(['b']);
  });

  it('three consecutive misses, 5 s apart, make the machine unreachable no-answer; a probe answer resets the count', async () => {
    const { tracker, clock, probed, answers, audit } = make();
    tracker.start({ id: 'p1', awake: [SELF, B], asleep: [] });
    tracker.decided('p1', 4);
    tracker.receiveOutcome('self', body());
    await tracker.step();
    const tick = async (ok: boolean) => {
      clock.now += 5000;
      answers['b'] = ok;
      await tracker.step();
    };
    await tick(false);
    await tick(false);
    await tick(true);
    await tick(false);
    await tick(false);
    expect(tracker.read('p1')!.settled).toBe(false);
    await tick(false);
    expect(probed).toHaveLength(6);
    expect(tracker.read('p1')!.settled).toBe(true);
    expect(states(tracker)['b']).toBe('unreachable/no-answer');
    expect(audit.some((a) => a['event'] === 'log.await.unreachable' && a['node'] === 'b' && a['code'] === 'no-answer')).toBe(true);
    await tick(false);
    expect(probed).toHaveLength(6);
  });

  it('a probe that throws counts as a miss and is audited', async () => {
    const { clock, audit, store } = make();
    const t = new AwaitTracker({ store, settings, now: () => clock.now, self: 'self', probe: async () => { throw new Error('boom'); }, audit: (r) => audit.push(r) });
    t.start({ id: 'p1', awake: [SELF, B], asleep: [] });
    t.decided('p1', 4);
    await t.step();
    clock.now += 5000;
    await t.step();
    expect(audit.find((a) => a['event'] === 'log.await.probe-error')).toMatchObject({ node: 'b' });
  });

  it('at the ceiling every silent awake machine (self included) is unreachable no-outcome-in-time', async () => {
    const { tracker, clock, answers } = make();
    answers['b'] = true;
    tracker.start({ id: 'p1', awake: [SELF, B], asleep: [] });
    tracker.decided('p1', 4);
    clock.now += 59_999;
    await tracker.step();
    expect(tracker.read('p1')!.settled).toBe(false);
    clock.now += 1;
    await tracker.step();
    expect(tracker.read('p1')!.settled).toBe(true);
    expect(states(tracker)).toEqual({ self: 'unreachable/no-outcome-in-time', b: 'unreachable/no-outcome-in-time' });
  });

  it('an undecided command at the ceiling reads as not-decided with the fix', async () => {
    const { tracker, clock, audit } = make();
    tracker.start({ id: 'p1', awake: [SELF, B], asleep: [] });
    clock.now += 60_000;
    await tracker.step();
    const r = tracker.read('p1')!;
    expect(r.settled).toBe(true);
    expect(r.view).toMatchObject({ kind: 'not-decided', id: 'p1' });
    expect(audit.some((a) => a['event'] === 'log.await.not-decided')).toBe(true);
  });

  it('the revision grows with every change and not without one', async () => {
    const { tracker, clock } = make();
    tracker.start({ id: 'p1', awake: [SELF, B], asleep: [] });
    const r0 = tracker.read('p1')!.revision;
    tracker.decided('p1', 4);
    const r1 = tracker.read('p1')!.revision;
    expect(r1).toBeGreaterThan(r0);
    tracker.decided('p1', 4);
    await tracker.step();
    expect(tracker.read('p1')!.revision).toBe(r1);
    tracker.receiveOutcome('b', body());
    expect(tracker.read('p1')!.revision).toBeGreaterThan(r1);
    clock.now += 0;
  });
});

describe('AwaitTracker: held watch', () => {
  afterEach(() => vi.useRealTimers());

  /** Follows a promise without waiting on it. */
  const follow = <T>(p: Promise<T>) => {
    const seen: { done: boolean; value?: T } = { done: false };
    void p.then((value) => Object.assign(seen, { done: true, value }));
    return seen;
  };

  it('has no timer: it is still held after an hour, and answers at the change', async () => {
    vi.useFakeTimers();
    const { tracker } = make();
    tracker.start({ id: 'p1', awake: [SELF, B], asleep: [] });
    const held = follow(tracker.watch('p1', 1));
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(held.done).toBe(false);
    tracker.decided('p1', 4);
    await vi.advanceTimersByTimeAsync(0);
    expect(held.value).toMatchObject({ revision: 2, settled: false });
  });

  it('release answers the named watcher only, with the record unchanged', async () => {
    const { tracker } = make();
    tracker.start({ id: 'p1', awake: [SELF, B], asleep: [] });
    const mine = follow(tracker.watch('p1', 1, 'w1'));
    const other = follow(tracker.watch('p1', 1, 'w2'));
    tracker.release('w1');
    await Promise.resolve();
    await Promise.resolve();
    expect(mine.value).toMatchObject({ revision: 1, settled: false });
    expect(other.done).toBe(false);
    tracker.close();
  });

  it('a release that arrives before its watch answers that watch at once, once', async () => {
    const { tracker } = make();
    tracker.start({ id: 'p1', awake: [SELF, B], asleep: [] });
    tracker.release('w1');
    await expect(tracker.watch('p1', 1, 'w1')).resolves.toMatchObject({ revision: 1 });
    const again = follow(tracker.watch('p1', 1, 'w1'));
    await Promise.resolve();
    expect(again.done).toBe(false);
    tracker.close();
  });

  it('the ceiling ends it', async () => {
    const { tracker, clock } = make();
    tracker.start({ id: 'p1', awake: [SELF, B], asleep: [] });
    const held = tracker.watch('p1', 1);
    clock.now += 60_000;
    await tracker.step();
    await expect(held).resolves.toMatchObject({ settled: true });
  });

  it('a call forgotten past resultHistory answers unknown instead of staying held', async () => {
    const { tracker } = make();
    tracker.start({ id: 'p1', awake: [SELF, B], asleep: [] });
    const held = tracker.watch('p1', 1);
    tracker.start({ id: 'p2', awake: [SELF], asleep: [] });
    tracker.start({ id: 'p3', awake: [SELF], asleep: [] });
    await expect(held).resolves.toBeUndefined();
  });

  it.each([
    ['a change', (t: AwaitTracker) => t.decided('p1', 4)],
    ['a failed proposal', (t: AwaitTracker) => t.fail('p1', { cause: 'c', fix: 'f' })],
  ])('%s that cannot be saved still answers the held request and throws', async (_name, change) => {
    const store = new MemoryAwaitStore();
    const { tracker } = make(store);
    tracker.start({ id: 'p1', awake: [SELF, B], asleep: [] });
    const held = tracker.watch('p1', 1);
    store.write = () => {
      throw new Error('disk full');
    };
    expect(() => change(tracker)).toThrow(/disk full/);
    await expect(held).resolves.toMatchObject({ revision: 2 });
  });
});

describe('AwaitTracker: persistence', () => {
  it('survives a reopen and goes on (probes resume, the history is bounded by resultHistory)', async () => {
    const first = make(new FileAwaitStore(dir));
    first.tracker.start({ id: 'p1', awake: [SELF, B], asleep: [SLEEPER] });
    first.tracker.decided('p1', 4);
    first.tracker.receiveOutcome('self', body());

    const second = make(new FileAwaitStore(dir));
    expect(second.tracker.read('p1')).toMatchObject({ settled: false });
    second.tracker.receiveOutcome('b', body());
    expect(second.tracker.read('p1')!.settled).toBe(true);

    second.tracker.start({ id: 'p2', awake: [SELF], asleep: [] });
    second.tracker.start({ id: 'p3', awake: [SELF], asleep: [] });
    expect(second.tracker.read('p1')).toBeUndefined();
    expect(second.tracker.read('p3')).toBeDefined();
  });

  it('a corrupt awaits.json stops the caller and names the file', () => {
    mkdirSync(logDir(dir), { recursive: true });
    const file = join(logDir(dir), 'awaits.json');
    writeFileSync(file, '{nope');
    expect(() => new FileAwaitStore(dir).read()).toThrow(file);
  });

  it('start refuses a second await with the same id', () => {
    const { tracker } = make();
    tracker.start({ id: 'p1', awake: [SELF], asleep: [] });
    expect(() => tracker.start({ id: 'p1', awake: [SELF], asleep: [] })).toThrow(/p1/);
  });
});

describe('AwaitTracker: per-sender cap on rejected outcomes', () => {
  it('lists the first awaitMaxRejectsPerSender unknown-await rejections of a sender, then ONE flood line, nothing more', () => {
    const { tracker, audit } = make();
    const cap = settings.awaitMaxRejectsPerSender;
    for (let i = 0; i < cap + 5; i++) tracker.receiveOutcome('b', body({ proposalId: `x${i}` }));
    expect(audit.filter((a) => a['event'] === 'log.outcome.rejected')).toHaveLength(cap);
    const flood = audit.filter((a) => a['event'] === 'log.outcome.flood');
    expect(flood).toHaveLength(1);
    expect(flood[0]).toMatchObject({ node: 'b', cap });
    // another sender has its own count
    tracker.receiveOutcome('c', body({ proposalId: 'y' }));
    expect(audit.filter((a) => a['event'] === 'log.outcome.rejected')).toHaveLength(cap + 1);
  });
});

describe('await settings', () => {
  it('have defaults in log-settings (no constants in the tracker) and are validated', () => {
    expect(DEFAULT_LOG_SETTINGS).toMatchObject({ awaitProbeIntervalMs: 5000, awaitProbeMisses: 3, awaitCeilingSeconds: 600, awaitMaxReasonChars: 200, outcomeLifetimeSeconds: 86_400, awaitMaxRejectsPerSender: 100 });
    writeFileSync(logSettingsFile(dir), JSON.stringify({ v: 1, outcomeLifetimeSeconds: 0 }));
    expect(() => readLogSettings(dir)).toThrow(/outcomeLifetimeSeconds/);
    writeFileSync(logSettingsFile(dir), JSON.stringify({ v: 1, awaitMaxRejectsPerSender: 0 }));
    expect(() => readLogSettings(dir)).toThrow(/awaitMaxRejectsPerSender/);
    writeFileSync(logSettingsFile(dir), JSON.stringify({ v: 1, awaitCeilingSeconds: 90 }));
    expect(readLogSettings(dir).awaitCeilingSeconds).toBe(90);
    writeFileSync(logSettingsFile(dir), JSON.stringify({ v: 1, awaitProbeMisses: 0 }));
    expect(() => readLogSettings(dir)).toThrow(/awaitProbeMisses/);
  });
});
