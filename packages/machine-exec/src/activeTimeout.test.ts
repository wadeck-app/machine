import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { activeTimeout } from './activeTimeout.js';

// A machine that suspends comes back with the wall time elapsed: the timeout counts ACTIVE time only. Fake clock: setSystemTime jumps the wall clock without
// running any timer, exactly what a suspend does.

const SUSPEND = { tickMs: 1000, gapMs: 5000 };
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('activeTimeout', () => {
  it('fires after timeoutMs of active time', () => {
    const fired = vi.fn();
    activeTimeout({ timeoutMs: 30_000, suspend: SUSPEND, onTimeout: fired });
    vi.advanceTimersByTime(29_000);
    expect(fired).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(fired).toHaveBeenCalledTimes(1);
  });
  it('a suspend of 46 s does not count: no timeout, the gap is reported', () => {
    const fired = vi.fn();
    const t = activeTimeout({ timeoutMs: 30_000, suspend: SUSPEND, onTimeout: fired });
    vi.advanceTimersByTime(2000);
    vi.setSystemTime(Date.now() + 46_000);
    vi.advanceTimersByTime(1000);
    expect(fired).not.toHaveBeenCalled();
    expect(t.suspendedMs()).toBe(46_000);
    // the active time goes on from where it was: 3 s used, 27 s left
    vi.advanceTimersByTime(25_000);
    expect(fired).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2000);
    expect(fired).toHaveBeenCalledTimes(1);
  });
  it('a jitter under gapMs is not a suspend', () => {
    const t = activeTimeout({ timeoutMs: 30_000, suspend: SUSPEND, onTimeout: vi.fn() });
    vi.setSystemTime(Date.now() + 3000);
    vi.advanceTimersByTime(1000);
    expect(t.suspendedMs()).toBe(0);
  });
  it('stop() measures a suspend that ended after the last tick and clears the timer', () => {
    const fired = vi.fn();
    const t = activeTimeout({ timeoutMs: 30_000, suspend: SUSPEND, onTimeout: fired });
    vi.advanceTimersByTime(500);
    vi.setSystemTime(Date.now() + 20_000);
    t.stop();
    expect(t.suspendedMs()).toBe(19_500);
    vi.advanceTimersByTime(60_000);
    expect(fired).not.toHaveBeenCalled();
  });
  it('without a suspend setting it is a plain timer', () => {
    const fired = vi.fn();
    const t = activeTimeout({ timeoutMs: 30_000, onTimeout: fired });
    vi.setSystemTime(Date.now() + 46_000);
    vi.advanceTimersByTime(30_000);
    expect(fired).toHaveBeenCalledTimes(1);
    expect(t.suspendedMs()).toBe(0);
  });
});
