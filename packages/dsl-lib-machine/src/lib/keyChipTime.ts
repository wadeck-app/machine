import { formatCountdown } from './adminKeyHolder.js';

// What the admin key chip shows of the time left, in five proposals (A/B test "keychip-time", dev dock of the host), and WHEN it must be drawn again. Pure: no
// clock, no timer; the chip owns them. Every approximate text is rounded UP (never less than the truth). The real locking time is the holder's, untouched here.

export type KeyTimeVariant = 'A' | 'B' | 'C' | 'D' | 'E';

/** Strictly under this, the chip is in its warning state (icon, colour), in every variant. */
export const WARN_BELOW_MS = 60_000;

const SECOND = 1000;
const HALF_MINUTE = 30_000;
const MINUTE = 60_000;

export const isWarning = (ms: number): boolean => ms < WARN_BELOW_MS;

const clockOf = (totalSeconds: number): string => `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, '0')}`;

/** B: `~4:30`, steps of 30 s rounded up. Zero or negative: `0:00` (no approximation of nothing). */
export function formatHalfMinutes(ms: number): string {
  if (ms <= 0) {
    return '0:00';
  }
  return `~${clockOf((Math.ceil(ms / HALF_MINUTE) * HALF_MINUTE) / SECOND)}`;
}

/** C: `~5 min`, whole minutes rounded up. Zero or negative: `0 min`. */
export function formatWholeMinutes(ms: number): string {
  if (ms <= 0) {
    return '0 min';
  }
  return `~${Math.ceil(ms / MINUTE)} min`;
}

/** D: `<1 min` under 60 s, then whole minutes rounded up (`5 min`). */
export function formatCoarse(ms: number): string {
  return ms < WARN_BELOW_MS ? '<1 min' : `${Math.ceil(ms / MINUTE)} min`;
}

export interface KeyTimeView {
  /** The text to draw, or null when the variant draws the draining bar instead (E, before the last minute). */
  text: string | null;
  warning: boolean;
}

export function keyTimeOf(variant: KeyTimeVariant, ms: number): KeyTimeView {
  const warning = isWarning(ms);
  switch (variant) {
    case 'A':
      return { text: formatCountdown(ms), warning };
    case 'B':
      return { text: formatHalfMinutes(ms), warning };
    case 'C':
      return { text: formatWholeMinutes(ms), warning };
    case 'D':
      return { text: formatCoarse(ms), warning };
    case 'E':
      return { text: warning ? formatCountdown(ms) : null, warning };
  }
}

// Time left before ceil(ms / step) goes down by one: the next moment the text of a stepped variant changes.
const untilStepDown = (ms: number, step: number): number => ms - (Math.ceil(ms / step) - 1) * step;

/**
 * Milliseconds until the chip must be drawn again (the next step boundary, or the warning threshold, whichever comes first), or null when nothing is left to
 * schedule (a locked key, or a text that cannot change any more). A stepped variant is NOT redrawn every second.
 */
export function msUntilNextChange(variant: KeyTimeVariant, ms: number): number | null {
  if (ms <= 0) {
    return null;
  }
  const toWarning = ms >= WARN_BELOW_MS ? ms - WARN_BELOW_MS + 1 : Infinity;
  const toStep = (() => {
    switch (variant) {
      case 'A':
        return untilStepDown(ms, SECOND);
      case 'B':
        return untilStepDown(ms, HALF_MINUTE);
      case 'C':
        return untilStepDown(ms, MINUTE);
      case 'D':
        return ms >= WARN_BELOW_MS ? untilStepDown(ms, MINUTE) : Infinity;
      case 'E':
        return untilStepDown(ms, ms >= WARN_BELOW_MS ? HALF_MINUTE : SECOND);
    }
  })();
  // A step boundary that lands on the threshold is drawn once, already in the warning state (not twice, a millisecond apart).
  const next = toWarning - toStep >= 0 && toWarning - toStep <= 1 ? toWarning : Math.min(toWarning, toStep);
  return Number.isFinite(next) ? next : null;
}

/** The length (in characters) the time box reserves at least, so the chip keeps its width when the text gets shorter or longer. */
export function minChars(variant: KeyTimeVariant): number {
  switch (variant) {
    case 'A':
    case 'E':
      // 0:59 ... 9:59
      return 4;
    case 'B':
      // ~0:30 ... ~9:30
      return 5;
    case 'C':
    case 'D':
      // ~1 min, <1 min
      return 6;
  }
}

/** `4 min 53 s`: the exact time left, rounded up to the second, for the accessible name. */
export function spokenCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / SECOND));
  const minutes = Math.floor(total / 60);
  return minutes > 0 ? `${minutes} min ${total % 60} s` : `${total} s`;
}
