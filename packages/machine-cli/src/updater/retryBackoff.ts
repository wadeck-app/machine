// When a failed (not rolled-back) update is tried again by a background run (MACH-247). Pure: the updater and the notices share it.

const MIN = 60_000;
/** Wait after the 1st, 2nd and 3rd failed attempt; every later one waits the last value. */
export const RETRY_DELAYS_MS = [30 * MIN, 120 * MIN, 360 * MIN, 1440 * MIN] as const;

export function retryDelayMs(attempts: number): number {
  const index = Math.min(Math.max(Math.trunc(attempts), 1), RETRY_DELAYS_MS.length) - 1;
  return RETRY_DELAYS_MS[index] as number;
}

/** "30 min", "2 h", "1 day": a duration for a person. */
export function durationText(ms: number): string {
  const min = Math.max(1, Math.ceil(ms / MIN));
  if (min < 60) {
    return `${min} min`;
  }
  if (min % 1440 === 0) {
    return `${min / 1440} day${min === 1440 ? '' : 's'}`;
  }
  if (min % 60 === 0) {
    return `${min / 60} h`;
  }
  return `${Math.floor(min / 60)} h ${min % 60} min`;
}

/** Records written before MACH-247 have no `retryable`: a failed install (not a rollback) says "failed (" in its error. */
export function isRetryable(blocked: { retryable?: boolean; error: string }): boolean {
  return blocked.retryable ?? blocked.error.startsWith('failed (');
}
