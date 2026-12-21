import { describe, expect, it } from 'vitest';
import { blankBefore, createSteps, STEP_SEPARATOR, trackedSay } from './steps.js';

const SEP = '============================================================';

// Step headers of the multi-step commands: one helper, one style (decision 67).

function collect() {
  let text = '';
  return { say: (t: string) => (text += t), text: () => text };
}

describe('step headers', () => {
  it('prints a blank line, the separator of = (60 wide, one constant), a blank line, then ONE line "  Step n/N   Title" and a blank line, numbered over the whole plan', () => {
    const out = collect();
    const steps = createSteps(trackedSay(out.say), [
      { key: 'a', title: 'First' },
      { key: 'b', title: 'Second' },
      { key: 'c', title: 'Third' },
    ]);
    steps.begin('a');
    steps.begin('b');
    steps.begin('c');
    expect(STEP_SEPARATOR).toBe(SEP);
    expect(out.text()).toBe(`\n${SEP}\n\n  Step 1/3   First\n\n${SEP}\n\n  Step 2/3   Second\n\n${SEP}\n\n  Step 3/3   Third\n\n`);
  });

  it('a step already done prints nothing and is not counted', () => {
    const out = collect();
    const steps = createSteps(trackedSay(out.say), [
      { key: 'identity', title: 'Identity', skipped: true },
      { key: 'login', title: 'Relay login', skipped: true },
      { key: 'candidacy', title: 'Candidacy' },
      { key: 'done', title: 'Done' },
    ]);
    expect(steps.total).toBe(2);
    steps.begin('candidacy');
    steps.begin('done');
    expect(out.text()).toBe(`\n${SEP}\n\n  Step 1/2   Candidacy\n\n${SEP}\n\n  Step 2/2   Done\n\n`);
    expect(out.text()).not.toMatch(/already done/);
  });

  it('with a tracked output there is exactly one blank line before a header, whatever the prose before ended with', () => {
    for (const before of ['prose\n\n', 'prose\n', 'prose']) {
      const out = collect();
      const say = trackedSay(out.say);
      const steps = createSteps(say, [
        { key: 'a', title: 'A' },
        { key: 'b', title: 'B' },
      ]);
      steps.begin('a');
      say(before);
      steps.begin('b');
      const missing = before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
      expect(out.text()).toBe(`\n${SEP}\n\n  Step 1/2   A\n\n${before}${missing}${SEP}\n\n  Step 2/2   B\n\n`);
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

  it('a header, prose that ends with a blank line, a skipped step, the next header: still one blank line before each separator', () => {
    const out = collect();
    const say = trackedSay(out.say);
    const steps = createSteps(say, [
      { key: 'a', title: 'A' },
      { key: 'b', title: 'B', skipped: true },
      { key: 'c', title: 'C' },
    ]);
    steps.begin('a');
    say('body\n\n');
    steps.begin('c');
    expect(out.text()).toBe(`\n${SEP}\n\n  Step 1/2   A\n\nbody\n\n${SEP}\n\n  Step 2/2   C\n\n`);
  });

  it('a path of one step prints nothing (a header would announce steps that do not exist)', () => {
    const out = collect();
    const steps = createSteps(out.say, [{ key: 'only', title: 'Only' }]);
    steps.begin('only');
    expect(out.text()).toBe('');
    expect(steps.total).toBe(1);
  });

  it('has() tells whether a step is on the path', () => {
    const steps = createSteps(() => undefined, [
      { key: 'a', title: 'A' },
      { key: 'b', title: 'B' },
    ]);
    expect(steps.has('a')).toBe(true);
    expect(steps.has('zzz')).toBe(false);
  });

  it('is plain ASCII', () => {
    const out = collect();
    const steps = createSteps(out.say, [
      { key: 'a', title: 'A', skipped: true },
      { key: 'b', title: 'B' },
    ]);
    steps.begin('b');
    expect(out.text()).toBe('');
    const two = createSteps(out.say, [{ key: 'a', title: 'A' }, { key: 'b', title: 'B' }]);
    two.begin('a');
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
    const steps = createSteps(() => undefined, [
      { key: 'a', title: 'A' },
      { key: 'b', title: 'B' },
    ]);
    steps.begin('a');
    expect(() => steps.begin('a')).toThrow(/already passed|went back|order/i);
  });
});
