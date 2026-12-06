// What the admin key chip shows of the time left, and WHEN it must be drawn again. Pure: no clock, no timer; the chip owns them. Chosen 2026-12-06 after an
// A/B test of five proposals (the "~N min" family, in steps of 5 minutes). The label is ROUNDED TO THE NEAREST step (2.5 min at most away), so an hour just
// chosen reads "~60 min" and not "~55 min" (2026-12-06, user: the rounding down looked wrong). The exact time is in the tooltip. The real locking time is the holder's.

/** Strictly under this, the chip is in its warning state (icon, colour). */
export const WARN_BELOW_MS = 60_000;

const SECOND = 1000;
const MINUTE = 60_000;
const STEP_MINUTES = 5;
const STEP = STEP_MINUTES * MINUTE;

// The step (a multiple of 5 min, counted in steps) nearest to the time left, from 5 min up.
const stepOf = (ms: number): number => Math.floor((ms + STEP / 2) / STEP);

export const isWarning = (ms: number): boolean => ms < WARN_BELOW_MS;

/** How many characters the time box reserves ("~60 min" and "< 5 min" are the longest texts), so the chip keeps its width from one text to the next. */
export const KEY_TIME_CHARS = 7;

/**
 * `~55 min` from 5 min up (multiples of 5, rounded to the nearest), `< 5 min` under 5 min, `< 1 min` under 1 min (zero and negative included: a locked key is not drawn).
 */
export function formatKeyTime(ms: number): string {
  if (ms < WARN_BELOW_MS) {
    return '< 1 min';
  }
  if (ms < STEP) {
    return `< ${STEP_MINUTES} min`;
  }
  return `~${stepOf(ms) * STEP_MINUTES} min`;
}

/**
 * Milliseconds until the chip must be drawn again: the moment the time left goes under the lower edge of the step it is in (from 5 min up), or under 1 min (text and
 * warning change together). Null when nothing is left to schedule: under 1 min the text cannot change any more, and a locked key is not drawn. Never per second.
 */
export function msUntilNextChange(ms: number): number | null {
  if (ms < WARN_BELOW_MS) {
    return null;
  }
  if (ms < STEP) {
    return ms - WARN_BELOW_MS + 1;
  }
  // The text changes under the middle of the step, but the step of 5 min (shown from 5:00 to 7:29) changes at 5:00.
  const n = stepOf(ms);
  const lower = n === 1 ? STEP : (n - 0.5) * STEP;
  return ms - lower + 1;
}

/** `4 min 53 s`: the exact time left, rounded up to the second, for the accessible name. */
export function spokenCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / SECOND));
  const minutes = Math.floor(total / 60);
  return minutes > 0 ? `${minutes} min ${total % 60} s` : `${total} s`;
}
