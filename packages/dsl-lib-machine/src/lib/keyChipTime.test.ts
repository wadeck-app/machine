import { describe, expect, it } from 'vitest';
import { formatCoarse, formatHalfMinutes, formatWholeMinutes, isWarning, keyTimeOf, minChars, msUntilNextChange, spokenCountdown } from './keyChipTime.js';

const S = 1000;
const MIN = 60 * S;

describe('formatHalfMinutes (variant B: steps of 30 s, rounded UP, leading ~)', () => {
  it('rounds up to the next 30 s so it never says less than the truth', () => {
    expect(formatHalfMinutes(4 * MIN + 1)).toBe('~4:30');
    expect(formatHalfMinutes(4 * MIN + 30 * S)).toBe('~4:30');
    expect(formatHalfMinutes(4 * MIN + 30 * S + 1)).toBe('~5:00');
    expect(formatHalfMinutes(4 * MIN)).toBe('~4:00');
  });
  it('boundaries around 60 s and the last seconds', () => {
    expect(formatHalfMinutes(MIN + 1)).toBe('~1:30');
    expect(formatHalfMinutes(MIN)).toBe('~1:00');
    expect(formatHalfMinutes(MIN - 1)).toBe('~1:00');
    expect(formatHalfMinutes(30 * S + 1)).toBe('~1:00');
    expect(formatHalfMinutes(30 * S)).toBe('~0:30');
    expect(formatHalfMinutes(1)).toBe('~0:30');
  });
  it('an hour', () => {
    expect(formatHalfMinutes(60 * MIN)).toBe('~60:00');
  });
  it('zero and negative: no approximation, 0:00', () => {
    expect(formatHalfMinutes(0)).toBe('0:00');
    expect(formatHalfMinutes(-5 * S)).toBe('0:00');
  });
});

describe('formatWholeMinutes (variant C: steps of 1 min, rounded UP, leading ~)', () => {
  it('rounds up to the next minute', () => {
    expect(formatWholeMinutes(5 * MIN)).toBe('~5 min');
    expect(formatWholeMinutes(4 * MIN + 1)).toBe('~5 min');
    expect(formatWholeMinutes(MIN + 1)).toBe('~2 min');
    expect(formatWholeMinutes(MIN)).toBe('~1 min');
    expect(formatWholeMinutes(MIN - 1)).toBe('~1 min');
    expect(formatWholeMinutes(1)).toBe('~1 min');
  });
  it('zero and negative: 0 min', () => {
    expect(formatWholeMinutes(0)).toBe('0 min');
    expect(formatWholeMinutes(-1)).toBe('0 min');
  });
});

describe('formatCoarse (variant D: words under 1 min, minutes above)', () => {
  it('under 60 s: "<1 min"; from 60 s: whole minutes rounded up, no ~', () => {
    expect(formatCoarse(MIN - 1)).toBe('<1 min');
    expect(formatCoarse(1)).toBe('<1 min');
    expect(formatCoarse(MIN)).toBe('1 min');
    expect(formatCoarse(MIN + 1)).toBe('2 min');
    expect(formatCoarse(5 * MIN)).toBe('5 min');
    expect(formatCoarse(4 * MIN + 1)).toBe('5 min');
  });
  it('zero and negative: "<1 min"', () => {
    expect(formatCoarse(0)).toBe('<1 min');
    expect(formatCoarse(-10)).toBe('<1 min');
  });
});

describe('keyTimeOf: what the chip shows per variant', () => {
  it('A: the exact countdown every second', () => {
    expect(keyTimeOf('A', 4 * MIN + 32 * S)).toEqual({ text: '4:32', warning: false });
    expect(keyTimeOf('A', 59 * S)).toEqual({ text: '0:59', warning: true });
  });
  it('B, C, D use their formats', () => {
    expect(keyTimeOf('B', 4 * MIN + 1).text).toBe('~4:30');
    expect(keyTimeOf('C', 4 * MIN + 1).text).toBe('~5 min');
    expect(keyTimeOf('D', 4 * MIN + 1).text).toBe('5 min');
  });
  it('E: no number (null: the chip draws the bar) until the last minute, then the exact countdown', () => {
    expect(keyTimeOf('E', 4 * MIN).text).toBeNull();
    expect(keyTimeOf('E', MIN).text).toBeNull();
    expect(keyTimeOf('E', MIN - 1)).toEqual({ text: '1:00', warning: true });
    expect(keyTimeOf('E', 45 * S)).toEqual({ text: '0:45', warning: true });
  });
  it('the warning starts strictly under 60 s in every variant, and zero or negative is a warning', () => {
    for (const v of ['A', 'B', 'C', 'D', 'E'] as const) {
      expect(keyTimeOf(v, MIN).warning).toBe(false);
      expect(keyTimeOf(v, MIN - 1).warning).toBe(true);
      expect(keyTimeOf(v, 0).warning).toBe(true);
      expect(keyTimeOf(v, -1).warning).toBe(true);
    }
    expect(isWarning(MIN)).toBe(false);
    expect(isWarning(MIN - 1)).toBe(true);
  });
});

describe('msUntilNextChange: the next update is at the next step boundary, never per second for a stepped variant', () => {
  it('A: the next second', () => {
    expect(msUntilNextChange('A', 4 * MIN + 32 * S)).toBe(S);
    expect(msUntilNextChange('A', 4 * MIN + 32 * S + 400)).toBe(400);
  });
  it('B: the next 30 s boundary', () => {
    // 4:41 left shows ~5:00 until 4:30 is reached: 11 s.
    expect(msUntilNextChange('B', 4 * MIN + 41 * S)).toBe(11 * S);
    expect(msUntilNextChange('B', 4 * MIN + 30 * S)).toBe(30 * S);
  });
  it('C: the next whole minute', () => {
    expect(msUntilNextChange('C', 4 * MIN + 41 * S)).toBe(41 * S);
    expect(msUntilNextChange('C', 4 * MIN)).toBe(MIN);
  });
  it('the warning threshold is always a boundary (the icon and the colour change at 59.999 s)', () => {
    expect(msUntilNextChange('B', MIN + 20 * S)).toBe(20 * S + 1);
    expect(msUntilNextChange('C', MIN + 20 * S)).toBe(20 * S + 1);
    // A step boundary that lands on the threshold is ONE redraw, not two redraws a millisecond apart.
    expect(msUntilNextChange('D', 3 * MIN + 10 * S)).toBe(10 * S);
    expect(msUntilNextChange('D', MIN + 20 * S)).toBe(20 * S + 1);
  });
  it('D: nothing to schedule once under 60 s (the text cannot change any more)', () => {
    expect(msUntilNextChange('D', 40 * S)).toBeNull();
  });
  it('E: 30 s while the bar drains, 1 s in the last minute', () => {
    expect(msUntilNextChange('E', 4 * MIN + 41 * S)).toBe(11 * S);
    expect(msUntilNextChange('E', 59 * S)).toBe(S);
  });
  it('stepped variants never ask for an update within one second of the previous one in the middle of a step', () => {
    for (const v of ['B', 'C', 'D'] as const) {
      expect(msUntilNextChange(v, 4 * MIN + 31 * S + 500)).toBeGreaterThan(S);
    }
  });
  it('zero and negative: nothing to schedule (the key is locked)', () => {
    for (const v of ['A', 'B', 'C', 'D', 'E'] as const) {
      expect(msUntilNextChange(v, 0)).toBeNull();
      expect(msUntilNextChange(v, -1)).toBeNull();
    }
  });
});

describe('minChars: the width a variant reserves so the chip never changes size', () => {
  it('is the length of the longest text the variant shows under 10 min (longer keys only widen it, see the chip)', () => {
    expect(minChars('A')).toBe(4);
    expect(minChars('B')).toBe(5);
    expect(minChars('C')).toBe(6);
    expect(minChars('D')).toBe(6);
    expect(minChars('E')).toBe(4);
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
