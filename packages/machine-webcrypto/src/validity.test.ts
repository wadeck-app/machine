import { hasNoExpiry as coreHasNoExpiry, MAX_VALID_DAYS as coreMaxDays, NO_EXPIRY_SECONDS as coreNoExpiry, registrationValidTo as coreValidTo } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { hasNoExpiry, MAX_VALID_DAYS, NO_EXPIRY_SECONDS, registrationValidTo } from './validity.js';

// Decision 130: the copy of machine-core `registration.ts` (no expiry by default), equal on every value.

const NOW = 1_800_000_000;

describe('validity (copy of machine-core)', () => {
  it('the constants are equal', () => {
    expect(NO_EXPIRY_SECONDS).toBe(coreNoExpiry);
    expect(NO_EXPIRY_SECONDS).toBe(100 * 365 * 86_400);
    expect(MAX_VALID_DAYS).toBe(coreMaxDays);
  });
  it('registrationValidTo is equal, with and without days, and refuses the same days', () => {
    for (const days of [undefined, 1, 365, 3650]) expect(registrationValidTo(NOW, days)).toBe(coreValidTo(NOW, days));
    for (const days of [0, 3651, 1.5, Number.NaN]) {
      expect(() => registrationValidTo(NOW, days)).toThrow(/the validity must be 1 to 3650 days; omit it for no expiry/);
      expect(() => coreValidTo(NOW, days)).toThrow(/the validity must be 1 to 3650 days; omit it for no expiry/);
    }
  });
  it('hasNoExpiry is equal', () => {
    for (const validTo of [registrationValidTo(NOW), registrationValidTo(NOW, 365), registrationValidTo(NOW, 3650), NOW - 1]) {
      expect(hasNoExpiry(validTo, NOW)).toBe(coreHasNoExpiry(validTo, NOW));
    }
  });
});
