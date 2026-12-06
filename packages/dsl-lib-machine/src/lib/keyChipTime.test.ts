import { describe, expect, it } from 'vitest';
import { formatKeyTime, isWarning, KEY_TIME_CHARS, msUntilNextChange, spokenCountdown } from './keyChipTime.js';

const S = 1000;
const MIN = 60 * S;

// The time of the admin key chip (chosen: whole-minute family "~N min", in steps of 5 minutes). The label never says MORE than the truth: it rounds DOWN.
describe('formatKeyTime: steps of 5 min, rounded DOWN, never more than the time left', () => {
  it('an hour and just under', () => {
    expect(formatKeyTime(60 * MIN)).toBe('~60 min');
    expect(formatKeyTime(60 * MIN - 1)).toBe('~55 min');
    expect(formatKeyTime(59 * MIN + 59 * S)).toBe('~55 min');
  });
  it('10:00 and 9:59, 5:00 and 4:59', () => {
    expect(formatKeyTime(10 * MIN)).toBe('~10 min');
    expect(formatKeyTime(10 * MIN - 1)).toBe('~5 min');
    expect(formatKeyTime(9 * MIN + 59 * S)).toBe('~5 min');
    expect(formatKeyTime(5 * MIN)).toBe('~5 min');
    expect(formatKeyTime(5 * MIN - 1)).toBe('< 5 min');
    expect(formatKeyTime(4 * MIN + 59 * S)).toBe('< 5 min');
  });
  it('1:00 and 0:59, zero and negative', () => {
    expect(formatKeyTime(MIN)).toBe('< 5 min');
    expect(formatKeyTime(MIN - 1)).toBe('< 1 min');
    expect(formatKeyTime(59 * S)).toBe('< 1 min');
    expect(formatKeyTime(1)).toBe('< 1 min');
    expect(formatKeyTime(0)).toBe('< 1 min');
    expect(formatKeyTime(-1)).toBe('< 1 min');
    expect(formatKeyTime(-5 * MIN)).toBe('< 1 min');
  });
  it('never exceeds the time left', () => {
    for (let ms = 1; ms <= 61 * MIN; ms += 7_919) {
      const m = /^~(\d+) min$/.exec(formatKeyTime(ms));
      if (m) {
        expect(Number(m[1]) * MIN).toBeLessThanOrEqual(ms);
      }
    }
  });
});

describe('isWarning: strictly under 60 s', () => {
  it('boundaries', () => {
    expect(isWarning(MIN)).toBe(false);
    expect(isWarning(MIN - 1)).toBe(true);
    expect(isWarning(0)).toBe(true);
    expect(isWarning(-1)).toBe(true);
  });
});

describe('msUntilNextChange: the chip is drawn again at a step boundary only, never per second', () => {
  it('between 5 min and an hour: when the time left goes under the next multiple of 5 min', () => {
    // 12:30 left shows ~10 min until it is under 10:00 (2:30 later, the text changes on the next millisecond).
    expect(msUntilNextChange(12 * MIN + 30 * S)).toBe(2 * MIN + 30 * S + 1);
    // Exactly 10:00 left still shows ~10 min: the change is one millisecond after the 10:00 mark.
    expect(msUntilNextChange(10 * MIN)).toBe(1);
    expect(msUntilNextChange(60 * MIN)).toBe(1);
    expect(msUntilNextChange(5 * MIN)).toBe(1);
  });
  it('the text is the new one at the scheduled moment, and the old one just before', () => {
    for (const left of [60 * MIN, 47 * MIN + 13 * S, 12 * MIN + 30 * S, 10 * MIN, 5 * MIN + 1, 5 * MIN]) {
      const d = msUntilNextChange(left)!;
      expect(formatKeyTime(left - d)).not.toBe(formatKeyTime(left));
      expect(formatKeyTime(left - d + 1)).toBe(formatKeyTime(left));
    }
  });
  it('under 5 min: the 1 min boundary (text and warning change together, ONE redraw)', () => {
    expect(msUntilNextChange(4 * MIN + 59 * S)).toBe(3 * MIN + 59 * S + 1);
    expect(msUntilNextChange(MIN)).toBe(1);
    const left = 3 * MIN;
    const d = msUntilNextChange(left)!;
    expect(isWarning(left - d)).toBe(true);
    expect(isWarning(left - d + 1)).toBe(false);
    expect(formatKeyTime(left - d)).toBe('< 1 min');
  });
  it('under 1 min, zero and negative: nothing left to schedule', () => {
    expect(msUntilNextChange(59 * S)).toBeNull();
    expect(msUntilNextChange(1)).toBeNull();
    expect(msUntilNextChange(0)).toBeNull();
    expect(msUntilNextChange(-1)).toBeNull();
  });
  it('is never within the same second as the previous update in the middle of a step', () => {
    expect(msUntilNextChange(12 * MIN + 30 * S)).toBeGreaterThan(S);
  });
});

describe('KEY_TIME_CHARS: the width reserved for every text, so the chip never changes size', () => {
  it('is at least the length of the longest text', () => {
    for (const ms of [60 * MIN, 55 * MIN, 10 * MIN, 5 * MIN, 4 * MIN, 30 * S]) {
      expect(formatKeyTime(ms).length).toBeLessThanOrEqual(KEY_TIME_CHARS);
    }
  });
});

describe('spokenCountdown: the exact time for the accessible name', () => {
  it('minutes and seconds, rounded up to the second', () => {
    expect(spokenCountdown(4 * MIN + 53 * S)).toBe('4 min 53 s');
    expect(spokenCountdown(4 * MIN + 52 * S + 1)).toBe('4 min 53 s');
    expect(spokenCountdown(5 * MIN)).toBe('5 min 0 s');
    expect(spokenCountdown(45 * S)).toBe('45 s');
  });
  it('zero and negative: 0 s', () => {
    expect(spokenCountdown(0)).toBe('0 s');
    expect(spokenCountdown(-3)).toBe('0 s');
  });
});
