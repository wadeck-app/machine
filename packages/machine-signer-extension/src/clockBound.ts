import type { Json } from '@wadeck-app/machine-webcrypto';

// The extension bounds the timestamps of the bodies it signs against ITS OWN clock. The convergent policy model decides the winner of a write by the signed `issuedAt`
// (convergent-policy-model.md section 7): without this, a page with a wrong clock could get a write dated 29 days ahead signed, a time bomb that beats every legitimate write
// until then. The target refuses it too (`clock-ahead`), but a document signed here is signed for good: the extension is the last place where the admin's clock is checked.

/** The skew allowance between the admin side and a target (`clockSkew.ts`): a body dated further ahead than this is refused. */
export const MAX_ISSUED_AT_AHEAD_SECONDS = 120;
/**
 * How far behind the extension clock `issuedAt` may be. A body is built by the page just before the request, so the real gap is seconds; 10 minutes absorbs a slow user
 * round trip and the 120 s skew. A backdated body is harmless for a restriction (it only loses against newer writes), but it is not harmless for a write that must win
 * (a block or a remove stamped in the past loses against a later allow), and it signals a wrong clock: refused so the admin fixes the clock rather than seeing a silent loss.
 */
export const MAX_ISSUED_AT_BEHIND_SECONDS = 600;

/**
 * The fields of each domain that are an instant the model compares with a clock. `issuedAt` is bounded on both sides, `notBefore` only ahead (a window opening in the future
 * is the same time bomb; the legitimate builders set `notBefore = issuedAt`). `notAfter` and `expiresAt` are bounded by the windows of the validators (30 days at most).
 * Not covered, said here: `machine/registration/v1` (it carries `validFrom`/`validTo`, no `issuedAt`: checked by the target against its own clock) and `pair-secret/v2`,
 * `unlock-check/v1` (never signed for a page).
 */
const BOUNDED_DOMAINS: Readonly<Record<string, { behind: readonly string[]; ahead: readonly string[] }>> = {
  'machine/policy/v1': { behind: ['issuedAt'], ahead: ['issuedAt', 'notBefore'] },
  'machine/policy-op/v1': { behind: ['issuedAt'], ahead: ['issuedAt', 'notBefore'] },
  'machine/revocation/v1': { behind: ['issuedAt'], ahead: ['issuedAt'] },
  'machine/aliases/v1': { behind: ['issuedAt'], ahead: ['issuedAt'] },
  'machine/notice-recipients/v1': { behind: ['issuedAt'], ahead: ['issuedAt'] },
  'machine/document/v2': { behind: ['issuedAt'], ahead: ['issuedAt'] },
  'machine/requests-list/v1': { behind: ['issuedAt'], ahead: ['issuedAt'] },
  'machine/policy-read/v1': { behind: ['issuedAt'], ahead: ['issuedAt'] }
};

/** The domains whose dates are bounded (the page reads the same list from `CLOCK_BOUND_DOMAINS` of machine-webcrypto: a test keeps them equal). */
export const BOUNDED_DOMAIN_NAMES: readonly string[] = Object.keys(BOUNDED_DOMAINS);

export interface ClockRefusal {
  code: 'clock-ahead' | 'clock-behind';
  message: string;
}

const iso = (seconds: number): string => new Date(seconds * 1000).toISOString();
const FIX = "fix the clock of this computer or of the page's machine; the extension clock is the Chrome machine's";

/** `null` when the body is inside the bounds (or its domain carries no such field), else the typed refusal. `now` is the extension clock, epoch seconds. */
export function checkBodyClock(domain: string, body: Record<string, Json>, now: number): ClockRefusal | null {
  const fields = BOUNDED_DOMAINS[domain];
  if (fields === undefined) {
    return null;
  }
  for (const field of fields.ahead) {
    const value = body[field];
    if (typeof value !== 'number') {
      continue;
    }
    if (value > now + MAX_ISSUED_AT_AHEAD_SECONDS) {
      return {
        code: 'clock-ahead',
        message: `${domain}: ${field} is ${iso(value)}, ${value - now} s ahead of the extension clock (${iso(now)}); at most ${MAX_ISSUED_AT_AHEAD_SECONDS} s is accepted, because a write dated ahead would win over every later write until then: ${FIX}`
      };
    }
  }
  for (const field of fields.behind) {
    const value = body[field];
    if (typeof value !== 'number') {
      continue;
    }
    if (value < now - MAX_ISSUED_AT_BEHIND_SECONDS) {
      return {
        code: 'clock-behind',
        message: `${domain}: ${field} is ${iso(value)}, ${now - value} s behind the extension clock (${iso(now)}); at most ${MAX_ISSUED_AT_BEHIND_SECONDS} s is accepted, because an old date loses against newer writes and shows a wrong clock: ${FIX}`
      };
    }
  }
  return null;
}
