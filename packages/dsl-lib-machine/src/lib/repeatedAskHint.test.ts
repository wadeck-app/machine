import { describe, expect, it } from 'vitest';
import { REPEATED_ASK_THRESHOLD, askedTimes, repeatedAskHint } from './repeatedAskHint.js';

describe('askedTimes: the count a refused row carries', () => {
  it('reads "105 times"', () => {
    expect(askedTimes('105 times')).toBe(105);
  });
  it('is undefined for a count that is not a number of times (waiting now, reported, 1 time)', () => {
    expect(askedTimes('waiting now')).toBeUndefined();
    expect(askedTimes('reported')).toBeUndefined();
    expect(askedTimes('1 time')).toBe(1);
  });
});

describe('repeatedAskHint: one short line when a once/short lifetime meets a command asked many times', () => {
  it('once: says the count and that one use is refused again', () => {
    expect(repeatedAskHint('105 times', 'once')).toBe('Asked 105 times: one use will be refused again. Pick a longer lifetime.');
  });
  it('15 min: says it expires', () => {
    expect(repeatedAskHint('105 times', '15m')).toBe('Asked 105 times: 15 min will expire and be refused again. Pick a longer lifetime.');
  });
  it('shows from the threshold, not below', () => {
    expect(repeatedAskHint(`${REPEATED_ASK_THRESHOLD} times`, 'once')).toBeDefined();
    expect(repeatedAskHint(`${REPEATED_ASK_THRESHOLD - 1} times`, 'once')).toBeUndefined();
  });
  it('a longer lifetime shows nothing', () => {
    for (const id of ['1h', '1d', '7d', '30d', 'permanent']) expect(repeatedAskHint('105 times', id)).toBeUndefined();
  });
  it('no count (held, notice): nothing', () => {
    expect(repeatedAskHint(undefined, 'once')).toBeUndefined();
    expect(repeatedAskHint('waiting now', 'once')).toBeUndefined();
  });
});

describe('repeatedAskHint of several rows (batch dialog): the most asked one speaks', () => {
  it('names the highest count', () => {
    expect(repeatedAskHint(['2 times', '105 times', 'waiting now'], 'once')).toBe('Asked 105 times: one use will be refused again. Pick a longer lifetime.');
  });
  it('nothing when no row reaches the threshold', () => {
    expect(repeatedAskHint(['2 times', 'reported'], 'once')).toBeUndefined();
  });
});
