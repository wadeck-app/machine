import { describe, expect, it } from 'vitest';
import {
  awaitProgress,
  awaitSettled,
  createAwait,
  reduceAwait,
  type AwaitEvent,
  type AwaitSettings,
  type AwaitState,
  type AwaitView,
  type AwaitOutcomeBody,
  type AwaitResult,
} from './awaitAggregate.js';

// awaitAggregate (awaited-call.md sections 2.3 to 2.5, 7): the origin-side reducer of an awaited call. Pure: time and probes are events.

const SETTINGS: AwaitSettings = { probeMisses: 3, ceilingMs: 600_000, maxReasonChars: 200 };
const PID = 'prop-1';
const A = [
  { uuid: 'ua', name: 'alpha' },
  { uuid: 'ub', name: 'bravo' },
  { uuid: 'uc', name: 'charlie' },
];
const S = [
  { uuid: 'ud', name: 'delta' },
  { uuid: 'ue', name: 'echo', leftAside: true },
];

function fresh(): AwaitState {
  return createAwait({ id: PID, submittedAt: 1000, awake: A, asleep: S, settings: SETTINGS });
}

function body(over: Partial<AwaitOutcomeBody> = {}): AwaitOutcomeBody {
  return { v: 1, proposalId: PID, index: 7, state: 'done', code: 'ok', exit: 0, divergent: false, ...over };
}

const okA = (node: string, over: Partial<AwaitOutcomeBody> = {}): AwaitEvent => ({ kind: 'outcome', node, body: body(over) });
const decided: AwaitEvent = { kind: 'decided', index: 7 };

function run(events: AwaitEvent[], from: AwaitState = fresh()): AwaitState {
  return events.reduce((s, e) => reduceAwait(s, e), from);
}

function resultOf(v: AwaitView | undefined): AwaitResult {
  if (v === undefined || v.kind !== 'result') {
    throw new Error(`expected a result view, got ${JSON.stringify(v)}`);
  }
  return v.result;
}

function machine(r: AwaitResult, uuid: string) {
  const m = r.machines.find((x) => x.uuid === uuid);
  if (m === undefined) {
    throw new Error(`no machine ${uuid} in ${JSON.stringify(r.machines)}`);
  }
  return m;
}

// Fixed-seed generator (mulberry32) and Fisher-Yates: no dependency.
function rng(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let x = t;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(items: T[], rand: () => number): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

const TERMINAL = ['applied', 'refused', 'failed', 'unreachable'];

describe('shape', () => {
  it('lists one entry per enrolled machine sorted by name; awake ones awaiting, sleepers pending-delivered-on-wake', () => {
    const r = resultOf(awaitProgress(fresh()));
    expect(r.id).toBe(PID);
    expect(r.complete).toBe(false);
    expect(r.machines.map((m) => m.machine)).toEqual(['alpha', 'bravo', 'charlie', 'delta', 'echo']);
    expect(machine(r, 'ua').state).toBe('awaiting');
    expect(machine(r, 'ud')).toMatchObject({ state: 'pending-delivered-on-wake', code: 'asleep', divergent: false });
    expect(machine(r, 'ue')).toMatchObject({ state: 'pending-delivered-on-wake', code: 'left-aside' });
    expect(awaitSettled(fresh())).toBeUndefined();
  });

  it('maps a body to the per-machine fields and completes when every awake machine is terminal', () => {
    const s = run([
      decided,
      okA('ua', { startedAt: '2026-12-27T10:00:00.000Z', durationMs: 120 }),
      okA('ub', { state: 'failed', kind: 'refused', code: 'refused', exit: 10, reason: 'not today', fix: 'ask the admin', divergent: false }),
      okA('uc', { state: 'failed', code: 'timeout', reason: 'killed after 30s', divergent: true, divergentSince: 7 }),
    ]);
    const r = resultOf(awaitSettled(s));
    expect(r.complete).toBe(true);
    expect(r.index).toBe(7);
    expect(machine(r, 'ua')).toEqual({
      machine: 'alpha', uuid: 'ua', state: 'applied', code: 'ok', exit: 0, divergent: false, startedAt: '2026-12-27T10:00:00.000Z', durationMs: 120,
    });
    expect(machine(r, 'ub')).toMatchObject({ state: 'refused', code: 'refused', exit: 10, reason: 'not today', fix: 'ask the admin' });
    expect(machine(r, 'uc')).toMatchObject({ state: 'failed', code: 'timeout', divergent: true, divergentSince: 7 });
  });

  it('an unknown state is failed-like, never applied; an unknown code stays an opaque string', () => {
    const s = run([decided, okA('ua', { state: 'weird' as never, code: 'brand-new' }), okA('ub'), okA('uc')]);
    expect(machine(resultOf(awaitSettled(s)), 'ua')).toMatchObject({ state: 'failed', code: 'brand-new' });
  });

  it('rejects an invalid construction loudly', () => {
    expect(() => createAwait({ id: PID, submittedAt: 0, awake: [], asleep: S, settings: SETTINGS })).toThrow(/awake/);
    expect(() => createAwait({ id: PID, submittedAt: 0, awake: A, asleep: [{ uuid: 'ua', name: 'x' }], settings: SETTINGS })).toThrow(/ua/);
    expect(() => createAwait({ id: PID, submittedAt: 0, awake: A, asleep: S, settings: { ...SETTINGS, probeMisses: 0 } })).toThrow(/probeMisses/);
  });
});

describe('p1 commutative and idempotent', () => {
  const outcomes: AwaitEvent[] = [
    okA('ua', { durationMs: 5 }),
    okA('ub', { state: 'failed', kind: 'refused', code: 'refused', exit: 10, reason: 'no' }),
    okA('uc', { state: 'failed', code: 'exit-nonzero', exit: 1, divergent: true, divergentSince: 7 }),
    okA('ud', { code: 'ok' }),
  ];
  const reference = run([decided, ...outcomes]);

  it('any permutation with random duplication and replay gives the same settled and live result', () => {
    const rand = rng(1313);
    for (let i = 0; i < 300; i++) {
      const pool = [decided, ...outcomes];
      const extra = Array.from({ length: Math.floor(rand() * 8) }, () => pool[Math.floor(rand() * pool.length)]!);
      const s = run(shuffle([...pool, ...extra], rand));
      expect(awaitSettled(s)).toEqual(awaitSettled(reference));
      expect(awaitProgress(s)).toEqual(awaitProgress(reference));
      expect(s.audit).toEqual([]);
    }
  });

  it('replaying the whole history on the final state changes nothing', () => {
    const again = run([decided, ...outcomes], reference);
    expect(again).toEqual(reference);
  });

  it('the decided event is not needed when an outcome is there: the index comes from the body', () => {
    const s = run(outcomes.slice(0, 3));
    expect(resultOf(awaitSettled(s)).index).toBe(7);
  });
});

describe('p2 always ends', () => {
  it('any event sequence ending with a tick past the ceiling leaves every awake machine terminal and the call complete', () => {
    const rand = rng(42);
    for (let i = 0; i < 300; i++) {
      const nodes = ['ua', 'ub', 'uc', 'ud', 'zz'];
      const evs: AwaitEvent[] = [decided];
      const n = Math.floor(rand() * 12);
      for (let k = 0; k < n; k++) {
        const node = nodes[Math.floor(rand() * nodes.length)]!;
        const pick = rand();
        if (pick < 0.35) {
          evs.push(okA(node, rand() < 0.5 ? { state: 'failed', code: 'exit-nonzero', divergent: true } : {}));
        } else if (pick < 0.8) {
          evs.push({ kind: 'probe', node, ok: rand() < 0.5, at: 1000 + Math.floor(rand() * 500_000) });
        } else {
          evs.push({ kind: 'tick', now: 1000 + Math.floor(rand() * 500_000) });
        }
      }
      const s = run([...shuffle(evs, rand), { kind: 'tick', now: 1000 + SETTINGS.ceilingMs }]);
      const r = resultOf(awaitSettled(s));
      expect(r.complete).toBe(true);
      for (const u of ['ua', 'ub', 'uc']) {
        expect(TERMINAL).toContain(machine(r, u).state);
      }
    }
  });

  it('a silent awake machine at the ceiling is unreachable/no-outcome-in-time with a fix that says unknown', () => {
    const s = run([decided, okA('ua'), okA('ub'), { kind: 'tick', now: 1000 + SETTINGS.ceilingMs - 1 }]);
    expect(awaitSettled(s)).toBeUndefined();
    const t = reduceAwait(s, { kind: 'tick', now: 1000 + SETTINGS.ceilingMs });
    const m = machine(resultOf(awaitSettled(t)), 'uc');
    expect(m).toMatchObject({ state: 'unreachable', code: 'no-outcome-in-time' });
    expect(m.fix).toMatch(/unknown/i);
    expect(m.fix).toContain(PID);
  });
});

describe('p3 sleepers', () => {
  it('never block, never count; a late outcome is stored and the settled result is unchanged, for every order', () => {
    const base = [decided, okA('ua'), okA('ub'), okA('uc')];
    const without = awaitSettled(run(base));
    expect(machine(resultOf(without), 'ud').state).toBe('pending-delivered-on-wake');
    const rand = rng(7);
    for (let i = 0; i < 100; i++) {
      const s = run(shuffle([...base, okA('ud', { state: 'failed', code: 'exit-nonzero', divergent: true }), okA('ue')], rand));
      expect(awaitSettled(s)).toEqual(without);
      expect(s.audit).toEqual([]);
      expect(Object.keys(s.bonus).sort()).toEqual(['ud', 'ue']);
      // result(id) later: the stored outcome shows in the live view.
      expect(machine(resultOf(awaitProgress(s)), 'ud')).toMatchObject({ state: 'failed', divergent: true });
    }
  });

  it('a sleeper alone never completes the call', () => {
    expect(awaitSettled(run([decided, okA('ud')]))).toBeUndefined();
  });

  it('a late outcome of an awake machine declared unreachable is stored; the settled result keeps unreachable, the live one shows it', () => {
    const s = run([decided, okA('ua'), okA('ub'), { kind: 'tick', now: 1000 + SETTINGS.ceilingMs }]);
    const late = reduceAwait(s, okA('uc'));
    expect(machine(resultOf(awaitSettled(late)), 'uc').state).toBe('unreachable');
    expect(machine(resultOf(awaitProgress(late)), 'uc').state).toBe('applied');
  });
});

describe('p4 first outcome wins', () => {
  it('a different second outcome is flagged and ignored; an identical one is silent', () => {
    const first = okA('ua', { durationMs: 1 });
    const other = okA('ua', { state: 'failed', code: 'exit-nonzero', divergent: true });
    let s = run([decided, first]);
    s = reduceAwait(s, first);
    expect(s.audit).toEqual([]);
    s = reduceAwait(s, other);
    s = reduceAwait(s, other);
    expect(s.audit).toEqual([{ kind: 'outcome-conflict', node: 'ua', proposalId: PID }]);
    expect(machine(resultOf(awaitProgress(s)), 'ua')).toMatchObject({ state: 'applied', durationMs: 1 });
  });
});

describe('p5 outcomes that must not count', () => {
  it('a node outside A and S is rejected and audited, never counted', () => {
    const s = run([decided, okA('stranger')]);
    expect(s.audit).toEqual([{ kind: 'outcome-rejected', node: 'stranger', proposalId: PID, cause: 'not-in-frozen-set' }]);
    expect(Object.keys(s.outcomes)).toEqual([]);
    expect(Object.keys(s.bonus)).toEqual([]);
    expect(resultOf(awaitProgress(s)).machines).toHaveLength(5);
  });

  it('an outcome for another proposal id is rejected and audited, whatever the sender', () => {
    const wrong: AwaitEvent = { kind: 'outcome', node: 'ua', body: body({ proposalId: 'other' }) };
    const s = run([decided, wrong, wrong]);
    expect(s.audit).toEqual([{ kind: 'outcome-rejected', node: 'ua', proposalId: 'other', cause: 'wrong-proposal' }]);
    expect(machine(resultOf(awaitProgress(s)), 'ua').state).toBe('awaiting');
  });

  it('an unknown body version is rejected with its cause, not read as v1', () => {
    const s = run([okA('ua', { v: 2 as never })]);
    expect(s.audit).toEqual([{ kind: 'outcome-rejected', node: 'ua', proposalId: PID, cause: 'unsupported-version' }]);
    expect(Object.keys(s.outcomes)).toEqual([]);
  });
});

describe('p6 U1 no answer', () => {
  const at = (t: number, ok: boolean): AwaitEvent => ({ kind: 'probe', node: 'uc', ok, at: t });
  const base = () => run([decided, okA('ua'), okA('ub')]);

  it('3 consecutive misses after the decision make the node unreachable/no-answer, at the exact time of the third', () => {
    let s = base();
    s = reduceAwait(s, at(5000, false));
    s = reduceAwait(s, at(10_000, false));
    expect(awaitSettled(s)).toBeUndefined();
    s = reduceAwait(s, at(15_000, false));
    expect(s.unreachable['uc']).toEqual({ code: 'no-answer', at: 15_000 });
    const m = machine(resultOf(awaitSettled(s)), 'uc');
    expect(m).toMatchObject({ state: 'unreachable', code: 'no-answer' });
    expect(m.fix).toMatch(/unknown/i);
  });

  it('a miss followed by an answer resets the count', () => {
    let s = base();
    for (const [t, ok] of [[5000, false], [10_000, false], [15_000, true], [20_000, false], [25_000, false]] as const) {
      s = reduceAwait(s, at(t, ok));
    }
    expect(awaitSettled(s)).toBeUndefined();
    s = reduceAwait(s, at(30_000, false));
    expect(s.unreachable['uc']).toEqual({ code: 'no-answer', at: 30_000 });
  });

  it('probes before the decision, for a node that already reported, or for a sleeper are ignored', () => {
    let s = run([at(1, false), at(2, false), at(3, false)]);
    expect(s.unreachable).toEqual({});
    s = run([decided, okA('uc'), at(1, false), at(2, false), at(3, false)]);
    expect(s.unreachable).toEqual({});
    s = run([decided, { kind: 'probe', node: 'ud', ok: false, at: 1 }, { kind: 'probe', node: 'ud', ok: false, at: 2 }, { kind: 'probe', node: 'ud', ok: false, at: 3 }]);
    expect(s.unreachable).toEqual({});
  });

  it('the threshold is an input', () => {
    let s = createAwait({ id: PID, submittedAt: 0, awake: A, asleep: [], settings: { ...SETTINGS, probeMisses: 1 } });
    s = run([decided, okA('ua'), okA('ub'), at(1, false)], s);
    expect(s.unreachable['uc']).toEqual({ code: 'no-answer', at: 1 });
  });
});

describe('p7 failing awake node', () => {
  it.each([
    ['exit 1', { code: 'exit-nonzero', exit: 1 }],
    ['timeout', { code: 'timeout' }],
    ['unsupported 75', { kind: 'unsupported' as const, code: 'unsupported', exit: 75 }],
  ])('%s is failed with its code and the divergent marker, kept per machine', (_n, over) => {
    const s = run([decided, okA('ua', { state: 'failed', divergent: true, divergentSince: 7, ...over }), okA('ub'), okA('uc')]);
    expect(machine(resultOf(awaitSettled(s)), 'ua')).toMatchObject({ state: 'failed', code: over.code, divergent: true, divergentSince: 7 });
  });

  it('a refusal and an applied command keep the divergent marker of an earlier failure of that node', () => {
    const s = run([
      decided,
      okA('ua', { divergent: true, divergentSince: 3 }),
      okA('ub', { state: 'failed', kind: 'refused', code: 'refused', exit: 10, divergent: true, divergentSince: 2 }),
      okA('uc'),
    ]);
    const r = resultOf(awaitSettled(s));
    expect(machine(r, 'ua')).toMatchObject({ state: 'applied', divergent: true, divergentSince: 3 });
    expect(machine(r, 'ub')).toMatchObject({ state: 'refused', divergent: true, divergentSince: 2 });
    expect(machine(r, 'uc').divergent).toBe(false);
  });
});

describe('p8 refusal', () => {
  it('bounds the reason to 200 chars and keeps printable ASCII only', () => {
    const long = `caf\u00e9 \u0001${'x'.repeat(300)}`;
    const s = run([decided, okA('ua', { state: 'failed', kind: 'refused', code: 'refused', exit: 10, reason: long, fix: `fix\n${'y'.repeat(300)}` }), okA('ub'), okA('uc')]);
    const m = machine(resultOf(awaitSettled(s)), 'ua');
    expect(m.state).toBe('refused');
    expect(m.reason!.length).toBe(200);
    expect(m.reason).toMatch(/^[\x20-\x7e]+$/);
    expect(m.reason!.startsWith('caf? ?')).toBe(true);
    expect(m.fix).toMatch(/^[\x20-\x7e]+$/);
    expect(m.fix!.length).toBeLessThanOrEqual(200);
  });
});

describe('p9 undecided at the ceiling', () => {
  it('gives the not-decided data and no result, with a fix that says do not resubmit blindly', () => {
    const s = run([{ kind: 'tick', now: 1000 + SETTINGS.ceilingMs }]);
    const v = awaitSettled(s);
    expect(v).toMatchObject({ kind: 'not-decided', id: PID, code: 'not-decided' });
    if (v?.kind !== 'not-decided') {
      throw new Error('unreachable');
    }
    expect(v.fix).toMatch(/resubmit/i);
    expect(v.fix).toContain(PID);
  });

  it('is sticky: a later decision does not turn the settled view into a result', () => {
    const s = run([{ kind: 'tick', now: 1000 + SETTINGS.ceilingMs }, decided, okA('ua'), okA('ub'), okA('uc')]);
    expect(awaitSettled(s)?.kind).toBe('not-decided');
  });

  it('a tick before the ceiling does not settle', () => {
    expect(awaitSettled(run([{ kind: 'tick', now: 1000 + SETTINGS.ceilingMs - 1 }]))).toBeUndefined();
  });
});

describe('persistence', () => {
  it('the state is plain JSON: a round trip through JSON continues the same way', () => {
    const mid = run([decided, okA('ua')]);
    const back = JSON.parse(JSON.stringify(mid)) as AwaitState;
    const rest = [okA('ub'), okA('uc')];
    expect(awaitSettled(run(rest, back))).toEqual(awaitSettled(run(rest, mid)));
  });

  it('reducing does not mutate the previous state', () => {
    const before = fresh();
    const snapshot = JSON.stringify(before);
    reduceAwait(before, okA('ua'));
    reduceAwait(before, decided);
    expect(JSON.stringify(before)).toBe(snapshot);
  });
});
