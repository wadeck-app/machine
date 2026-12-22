import { describe, expect, it } from 'vitest';
import { blankBefore, createSteps, MIN_NUMBERED_STEPS, trackedSay } from './steps.js';

// Step headers of the multi-step commands: one helper, one style (decision 67, shortened 2026-12-22: one line, no separator, nothing above the first one, none on a path of fewer than 4 steps).

function collect() {
  let text = '';
  return { say: (t: string) => (text += t), text: () => text };
}

const plan4 = [
  { key: 'a', title: 'First' },
  { key: 'b', title: 'Second' },
  { key: 'c', title: 'Third' },
  { key: 'd', title: 'Fourth' },
];

describe('step headers', () => {
  it('prints ONE line "  Step n/N   Title" per step, a blank line above every header except the first one (never a separator of =), numbered over the whole plan', () => {
    const out = collect();
    const steps = createSteps(trackedSay(out.say), plan4);
    for (const key of ['a', 'b', 'c', 'd']) steps.begin(key);
    expect(MIN_NUMBERED_STEPS).toBe(4);
    expect(out.text()).toBe('  Step 1/4   First\n\n  Step 2/4   Second\n\n  Step 3/4   Third\n\n  Step 4/4   Fourth\n');
    expect(out.text()).not.toContain('=');
  });

  it('a step already done prints nothing and is not counted', () => {
    const out = collect();
    const steps = createSteps(trackedSay(out.say), [
      { key: 'identity', title: 'Identity', skipped: true },
      { key: 'login', title: 'Relay login', skipped: true },
      { key: 'candidacy', title: 'Candidacy' },
      { key: 'b', title: 'B' },
      { key: 'c', title: 'C' },
      { key: 'done', title: 'Done' },
    ]);
    expect(steps.total).toBe(4);
    for (const key of ['candidacy', 'b', 'c', 'done']) steps.begin(key);
    expect(out.text()).toBe('  Step 1/4   Candidacy\n\n  Step 2/4   B\n\n  Step 3/4   C\n\n  Step 4/4   Done\n');
    expect(out.text()).not.toMatch(/already done/);
  });

  it('with a tracked output there is exactly one blank line before a header, whatever the prose before ended with', () => {
    for (const before of ['prose\n\n', 'prose\n', 'prose']) {
      const out = collect();
      const say = trackedSay(out.say);
      const steps = createSteps(say, plan4);
      steps.begin('a');
      say(before);
      steps.begin('b');
      const missing = before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
      expect(out.text()).toBe(`  Step 1/4   First\n${before}${missing}  Step 2/4   Second\n`);
    }
  });

  it('blankBefore: one blank line at the start and after a raw output, none after a blank line', () => {
    expect(blankBefore(() => undefined)).toBe('\n');
    const say = trackedSay(() => undefined);
    expect(blankBefore(say)).toBe('\n');
    say('x\n\n');
    expect(blankBefore(say)).toBe('');
    say('y\n');
    expect(blankBefore(say)).toBe('\n');
  });

  it('a first header after some prose has its blank line; a skipped step in the middle leaves no hole', () => {
    const out = collect();
    const say = trackedSay(out.say);
    const steps = createSteps(say, [
      { key: 'a', title: 'A' },
      { key: 'b', title: 'B', skipped: true },
      { key: 'c', title: 'C' },
      { key: 'd', title: 'D' },
      { key: 'e', title: 'E' },
    ]);
    say('[ok] identity created\n');
    steps.begin('a');
    say('body\n\n');
    steps.begin('c');
    expect(out.text()).toBe('[ok] identity created\n\n  Step 1/4   A\nbody\n\n  Step 2/4   C\n');
  });

  it('a path of fewer than 4 steps prints no header at all (it would announce a structure the person does not need)', () => {
    for (const n of [1, 2, 3]) {
      const out = collect();
      const steps = createSteps(
        out.say,
        plan4.slice(0, n),
      );
      for (const d of plan4.slice(0, n)) steps.begin(d.key);
      expect(out.text(), `${n} steps`).toBe('');
      expect(steps.total).toBe(n);
    }
  });

  it('has() tells whether a step is on the path', () => {
    const steps = createSteps(() => undefined, plan4);
    expect(steps.has('a')).toBe(true);
    expect(steps.has('zzz')).toBe(false);
  });

  it('is plain ASCII', () => {
    const out = collect();
    const steps = createSteps(out.say, plan4);
    steps.begin('a');
    expect(out.text()).toMatch(/^[\x0a\x20-\x7e]*$/);
  });

  it('fails loudly on a mistake of the caller: unknown step, going back, skipping a step that is not marked skipped, beginning a skipped step, duplicate keys', () => {
    const plan = () => [
      { key: 'a', title: 'A' },
      { key: 'b', title: 'B', skipped: true as const },
      { key: 'c', title: 'C' },
    ];
    const s1 = createSteps(() => undefined, plan());
    expect(() => s1.begin('zzz')).toThrow(/unknown step "zzz"/);
    const s2 = createSteps(() => undefined, plan());
    s2.begin('a');
    s2.begin('c');
    expect(() => s2.begin('a')).toThrow(/already passed|went back|order/i);
    const s3 = createSteps(() => undefined, plan());
    expect(() => s3.begin('c')).toThrow(/step "a" was never begun/);
    const s4 = createSteps(() => undefined, plan());
    s4.begin('a');
    expect(() => s4.begin('b')).toThrow(/marked as already done/);
    expect(() => createSteps(() => undefined, [{ key: 'x', title: 'X' }, { key: 'x', title: 'Y' }])).toThrow(/duplicate/i);
  });

  it('beginning the same step twice is refused', () => {
    const steps = createSteps(() => undefined, plan4);
    steps.begin('a');
    expect(() => steps.begin('a')).toThrow(/already passed|went back|order/i);
  });
});
