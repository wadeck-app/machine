// A timeout that counts ACTIVE time only. A machine that suspends comes back with the wall time elapsed: a plain timer would kill a command that was never slow.
// Every `tickMs` the wall clock is compared with the tick expected; a jump above `gapMs` is a suspend, it is added to `suspendedMs` and not counted in the budget.
// (An event loop stalled for more than gapMs looks the same and is discounted the same way.) Without `suspend` it is a plain timer.

export interface SuspendSettings {
  /** Period of the wall-clock check; it is also the granularity of the timeout. */
  tickMs: number;
  /** A tick later than expected by more than this is a suspend. */
  gapMs: number;
}

export interface ActiveTimeout {
  /** Clears the timer after one last measure (a suspend that ended after the last tick). */
  stop: () => void;
  /** Total wall time not counted so far. */
  suspendedMs: () => number;
}

export function activeTimeout(options: { timeoutMs: number; suspend?: SuspendSettings; onTimeout: () => void }): ActiveTimeout {
  const { timeoutMs, suspend, onTimeout } = options;
  if (suspend === undefined) {
    const timer = setTimeout(onTimeout, timeoutMs);
    return { stop: () => clearTimeout(timer), suspendedMs: () => 0 };
  }
  const start = Date.now();
  let last = start;
  let suspended = 0;
  const measure = (): number => {
    const now = Date.now();
    const extra = now - last - suspend.tickMs;
    last = now;
    if (extra > suspend.gapMs) {
      suspended += extra;
    }
    return now;
  };
  const timer = setInterval(() => {
    if (measure() - start - suspended >= timeoutMs) {
      clearInterval(timer);
      onTimeout();
    }
  }, suspend.tickMs);
  return {
    stop: () => {
      measure();
      clearInterval(timer);
    },
    suspendedMs: () => suspended,
  };
}
