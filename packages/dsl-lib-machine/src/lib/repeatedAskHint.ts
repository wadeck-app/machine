import { ALLOW_LIFETIME_OPTIONS } from './allowLifetimePref.js';

// A command refused many times and allowed for one call (or 15 minutes) is refused again at the next run: the owner sees "allowing the same command several times". Pure, no React.

/** From this many refusals a once/short lifetime gets the hint. */
export const REPEATED_ASK_THRESHOLD = 3;

// The lifetimes that end soon: ids of ALLOW_LIFETIME_OPTIONS.
const SHORT = new Set(['once', '15m']);

/** The count a row carries in its `countText` ("105 times"); undefined for "waiting now", "reported" or anything else. */
export function askedTimes(countText: string | undefined): number | undefined {
  const m = /^(\d+) times?$/.exec(countText ?? '');
  return m === null ? undefined : Number(m[1]);
}

/** The one-line hint, or undefined (rare command, no count, or a lifetime that lasts). The options stay the owner's choice. */
export function repeatedAskHint(countText: string | undefined | ReadonlyArray<string | undefined>, lifetimeId: string): string | undefined {
  // Several rows (the batch dialog): the most asked one speaks.
  const times = typeof countText === 'string' || countText === undefined ? askedTimes(countText) : Math.max(0, ...countText.map((t) => askedTimes(t) ?? 0)) || undefined;
  if (times === undefined || times < REPEATED_ASK_THRESHOLD || !SHORT.has(lifetimeId)) {
    return undefined;
  }
  const label = ALLOW_LIFETIME_OPTIONS.find((o) => o.value === lifetimeId)?.label ?? lifetimeId;
  const what = lifetimeId === 'once' ? 'one use will be refused again' : `${label} will expire and be refused again`;
  return `Asked ${times} times: ${what}. Pick a longer lifetime.`;
}
