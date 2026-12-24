import { describe, expect, it } from 'vitest';
import { BACKOFF_CONTENT_MAX_MS, BACKOFF_CONTENT_MIN_MS, BACKOFF_DEFERRED_MAX_MS, BACKOFF_DEFERRED_MS, CarryBackoff, classifyCarryRefusal } from './carryBackoff.js';

// carriers.md D-C13: a document the target does not ack stays held, so it is not offered again at every meeting.

const P = '11111111-1111-4111-8111-111111111111';
const Q = '22222222-2222-4222-8222-222222222222';
const HOUR = 3_600_000;

describe('classifyCarryRefusal', () => {
  it('names the three classes of a refusal reason', () => {
    expect(['refused', 'unverified', 'unknown-version', 'peer-too-old', 'unknown-kind', 'quota', 'whatever'].map(classifyCarryRefusal)).toEqual(Array(7).fill('content'));
    expect(['store-busy', 'store-full', 'store-unsupported', 'not-yet-valid', 'rate-limited'].map(classifyCarryRefusal)).toEqual(Array(5).fill('deferred'));
    expect(classifyCarryRefusal('waiting-predecessor')).toBe('waiting');
  });
});

describe('CarryBackoff', () => {
  const make = () => {
    const clock = { t: 1_000_000 };
    return { clock, b: new CarryBackoff(() => clock.t) };
  };

  it('offers a document nobody refused', () => {
    const { b } = make();
    expect(b.allowed(P, 'a')).toBe(true);
  });

  it('content refusal: again after 1 h, then 2 h, 4 h ... up to 24 h (fake clock)', () => {
    const { clock, b } = make();
    const delays: number[] = [];
    for (let i = 0; i < 8; i++) {
      const r = b.record(P, 'a', 'content');
      delays.push(r.delayMs);
      expect(b.allowed(P, 'a')).toBe(false);
      clock.t += r.delayMs - 1;
      expect(b.allowed(P, 'a')).toBe(false);
      clock.t += 1;
      expect(b.allowed(P, 'a')).toBe(true);
    }
    expect(delays).toEqual([HOUR, 2 * HOUR, 4 * HOUR, 8 * HOUR, 16 * HOUR, 24 * HOUR, 24 * HOUR, 24 * HOUR]);
    expect([BACKOFF_CONTENT_MIN_MS, BACKOFF_CONTENT_MAX_MS]).toEqual([HOUR, 24 * HOUR]);
  });

  it('deferred refusal: 10 minutes, doubling to a cap of 1 h', () => {
    const { clock, b } = make();
    const delays: number[] = [];
    for (let i = 0; i < 5; i++) {
      delays.push(b.record(P, 'a', 'deferred').delayMs);
      clock.t += delays.at(-1) as number;
    }
    expect(delays).toEqual([10 * 60_000, 20 * 60_000, 40 * 60_000, HOUR, HOUR]);
    expect([BACKOFF_DEFERRED_MS, BACKOFF_DEFERRED_MAX_MS]).toEqual([10 * 60_000, HOUR]);
  });

  it('is per (peer, id): another peer or another document is not held back', () => {
    const { b } = make();
    b.record(P, 'a', 'content');
    expect(b.allowed(Q, 'a')).toBe(true);
    expect(b.allowed(P, 'b')).toBe(true);
  });

  it('an ack or a success clears the entry, and the next refusal starts again at the minimum', () => {
    const { b } = make();
    b.record(P, 'a', 'content');
    b.record(P, 'a', 'content');
    b.clear(P, 'a');
    expect(b.allowed(P, 'a')).toBe(true);
    expect(b.record(P, 'a', 'content').delayMs).toBe(HOUR);
  });

  it('waiting-predecessor: held back 10 minutes, but released as soon as another document of that peer was handed over', () => {
    const { b } = make();
    b.record(P, 'v7', 'waiting');
    expect(b.allowed(P, 'v7')).toBe(false);
    b.releaseWaiting(P);
    expect(b.allowed(P, 'v7')).toBe(true);
    // a content refusal is not released by it
    b.record(P, 'bad', 'content');
    b.releaseWaiting(P);
    expect(b.allowed(P, 'bad')).toBe(false);
  });

  it('stays bounded: at most 1024 entries, the oldest forgotten', () => {
    const { b } = make();
    for (let i = 0; i < 1100; i++) b.record(P, `id${i}`, 'content');
    expect(b.size()).toBe(1024);
    expect(b.allowed(P, 'id0')).toBe(true);
    expect(b.allowed(P, 'id1099')).toBe(false);
  });
});
