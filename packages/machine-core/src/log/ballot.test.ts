import { describe, expect, it } from 'vitest';
import { compareBallots, parseBallot, randomizedBackoffMs } from './ballot.js';

describe('ballot order', () => {
  it('compares by counter, then by proposer id', () => {
    expect(compareBallots({ counter: 2, proposer: 'a' }, { counter: 1, proposer: 'z' })).toBeGreaterThan(0);
    expect(compareBallots({ counter: 1, proposer: 'a' }, { counter: 1, proposer: 'b' })).toBeLessThan(0);
    expect(compareBallots({ counter: 1, proposer: 'a' }, { counter: 1, proposer: 'a' })).toBe(0);
  });
  it('refuses a malformed ballot', () => {
    expect(() => parseBallot({ counter: -1, proposer: 'a' })).toThrow(/counter/);
    expect(() => parseBallot({ counter: 1, proposer: '' })).toThrow(/proposer/);
    expect(() => parseBallot(null)).toThrow(/ballot/);
  });
});

describe('randomized backoff', () => {
  it('maps the injected random into [min, max] and refuses bad settings', () => {
    expect(randomizedBackoffMs({ minMs: 200, maxMs: 5000 }, () => 0)).toBe(200);
    expect(randomizedBackoffMs({ minMs: 200, maxMs: 5000 }, () => 0.999999)).toBeLessThanOrEqual(5000);
    expect(() => randomizedBackoffMs({ minMs: 10, maxMs: 5 }, () => 0.5)).toThrow(/backoff/);
  });
});
