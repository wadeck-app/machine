import { describe, expect, it } from 'vitest';
import { PeerRateLimiter } from './peerRateLimiter.js';

describe('PeerRateLimiter', () => {
  function make(limit: number) {
    let now = 1000;
    const recorded: Array<Record<string, unknown>> = [];
    const limiter = new PeerRateLimiter(limit, 'x-rate-limited', () => now, (e) => recorded.push(e));
    return { limiter, recorded, tick: (s: number) => { now += s; } };
  }

  it('allows `limit` calls in a rolling minute, then limits and audits once per minute per peer', () => {
    const { limiter, recorded, tick } = make(2);
    expect(limiter.hit('a')).toBe(false);
    expect(limiter.hit('a')).toBe(false);
    expect(limiter.hit('a')).toBe(true);
    expect(limiter.hit('a')).toBe(true);
    expect(recorded).toEqual([{ event: 'x-rate-limited', source: 'a', limit: 2 }]);
    tick(61);
    expect(limiter.hit('a')).toBe(false);
  });

  it('counts each peer apart', () => {
    const { limiter } = make(1);
    expect(limiter.hit('a')).toBe(false);
    expect(limiter.hit('b')).toBe(false);
    expect(limiter.hit('a')).toBe(true);
  });

  it('audits again in the next minute when the limit is hit again', () => {
    const { limiter, recorded, tick } = make(1);
    limiter.hit('a');
    limiter.hit('a');
    tick(30);
    limiter.hit('a');
    expect(recorded).toHaveLength(1);
    tick(31);
    limiter.hit('a');
    limiter.hit('a');
    expect(recorded).toHaveLength(2);
  });
});
