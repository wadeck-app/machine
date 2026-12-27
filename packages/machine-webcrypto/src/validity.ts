// Copy of machine-core `registration.ts` (decision 130, no expiry by default); validity.test.ts checks both are equal.

/** 100 years of 365 days after validFrom: the date a registration without a limit carries. */
export const NO_EXPIRY_SECONDS = 100 * 365 * 86_400;

/** The explicit limits go from 1 to this many days. */
export const MAX_VALID_DAYS = 3650;

/** `validTo` of a registration signed at `validFrom`: with `days` the explicit limit (1 to 3650), without it no expiry. */
export function registrationValidTo(validFrom: number, days?: number): number {
  if (days === undefined) {
    return validFrom + NO_EXPIRY_SECONDS;
  }
  if (!Number.isSafeInteger(days) || days < 1 || days > MAX_VALID_DAYS) {
    throw new Error(`the validity must be 1 to ${MAX_VALID_DAYS} days; omit it for no expiry`);
  }
  return validFrom + days * 86_400;
}

/** True when `validTo` is a no-expiry date (more than half of NO_EXPIRY_SECONDS ahead). */
export function hasNoExpiry(validTo: number, now: number): boolean {
  return validTo - now >= NO_EXPIRY_SECONDS / 2;
}
