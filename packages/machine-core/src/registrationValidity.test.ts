import { describe, expect, it } from 'vitest';
import { generateSigningKeyPair, keyId } from './keys.js';
import { hasNoExpiry, NO_EXPIRY_SECONDS, registrationValidTo, signRegistration, verifyRegistration, type RegistrationBody } from './registration.js';

// A registration has no expiry by default (decision 130): validTo = validFrom + NO_EXPIRY_SECONDS. The signed format and the verifier are unchanged.

const NOW = 1_800_000_000;
const UUID = '6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f';

describe('NO_EXPIRY_SECONDS', () => {
  it('is 100 years of 365 days', () => {
    expect(NO_EXPIRY_SECONDS).toBe(100 * 365 * 86_400);
  });
});

describe('registrationValidTo', () => {
  it('without days: far future, NO_EXPIRY_SECONDS after validFrom', () => {
    expect(registrationValidTo(NOW)).toBe(NOW + NO_EXPIRY_SECONDS);
  });
  it('with days: the explicit limit', () => {
    expect(registrationValidTo(NOW, 30)).toBe(NOW + 30 * 86_400);
  });
  it('refuses days outside 1 to 3650, naming the fix', () => {
    for (const days of [0, 3651, 1.5, Number.NaN]) {
      expect(() => registrationValidTo(NOW, days)).toThrow(/the validity must be 1 to 3650 days; omit it for no expiry/);
    }
  });
});

describe('hasNoExpiry', () => {
  it('is true for a default registration, also long after it was signed', () => {
    expect(hasNoExpiry(registrationValidTo(NOW), NOW)).toBe(true);
    expect(hasNoExpiry(registrationValidTo(NOW), NOW + 5 * 365 * 86_400)).toBe(true);
  });
  it('is false for every explicit limit (at most 3650 days) and for a past date', () => {
    expect(hasNoExpiry(registrationValidTo(NOW, 3650), NOW)).toBe(false);
    expect(hasNoExpiry(registrationValidTo(NOW, 365), NOW)).toBe(false);
    expect(hasNoExpiry(NOW - 10, NOW)).toBe(false);
  });
});

describe('the verifier accepts a default registration', () => {
  it('signed with the far-future validTo, verified now and years later', () => {
    const admin = generateSigningKeyPair();
    const machine = generateSigningKeyPair();
    const body: RegistrationBody = { v: 1, uuid: UUID, name: 'desk', identityPublicKey: machine.publicKey, serial: NOW, validFrom: NOW, validTo: registrationValidTo(NOW), adminKeyId: keyId(admin.publicKey) };
    const signed = signRegistration(body, admin.privateKeyPkcs8);
    expect(verifyRegistration(signed, { adminPublicKey: admin.publicKey, now: NOW }).ok).toBe(true);
    expect(verifyRegistration(signed, { adminPublicKey: admin.publicKey, now: NOW + 20 * 365 * 86_400 }).ok).toBe(true);
  });
});
