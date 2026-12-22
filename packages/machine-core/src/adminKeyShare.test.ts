import { describe, expect, it } from 'vitest';
import { decryptAdminKey, encryptAdminKey, MAX_ITERATIONS, MIN_ITERATIONS } from './adminKey.js';
import { checkSharedPassphrase, reencryptAdminKey, SHARED_COPY_ITERATIONS, SHARED_PASSPHRASE_ADVISED_LENGTH, sharedCopyProblem, sharedPassphraseWarning } from './adminKeyShare.js';
import { generateSigningKeyPair } from './keys.js';

// WP7 of admin-key-distribution.md (decision 177, D-keyfile-reencrypt): before the first copy leaves a machine the holder re-encrypts the file with a stronger
// passphrase check and more iterations. The iteration count is a NAMED constant: its starting value is 4 times the old minimum and is NOT final, it must be
// fixed from one timed unlock (`machine admin key measure`).

const OLD = 'correct horse battery staple 7391';
const NEW = 'a much longer passphrase 4821 for sharing';
const pair = generateSigningKeyPair();
// Tests use the floor of the format: the KDF cost is not what is under test, and a test must not load the machine.
const CHEAP = { iterations: MIN_ITERATIONS };

describe('SHARED_COPY_ITERATIONS', () => {
  it('starts at 4 times today and stays inside the bounds the unlock reads', () => {
    expect(SHARED_COPY_ITERATIONS).toBe(4 * 600_000);
    expect(SHARED_COPY_ITERATIONS).toBeGreaterThan(MIN_ITERATIONS);
    expect(SHARED_COPY_ITERATIONS).toBeLessThanOrEqual(MAX_ITERATIONS);
  });
});

describe('checkSharedPassphrase', () => {
  it('accepts the general minimum (12 characters): a shared file refuses nothing the plain check accepts', () => {
    expect(checkSharedPassphrase('twelve chars!')).toEqual({ ok: true });
    expect(checkSharedPassphrase(NEW)).toEqual({ ok: true });
  });

  it('still refuses under 12 characters and too few distinct characters', () => {
    expect(checkSharedPassphrase('short one 1')).toMatchObject({ ok: false });
    expect(checkSharedPassphrase('aaaaaaaaaaaaaaaaaaaaaaaa')).toMatchObject({ ok: false });
  });
});

describe('sharedPassphraseWarning', () => {
  it('warns under the advised length with the exact text, never for a long one', () => {
    expect(SHARED_PASSPHRASE_ADVISED_LENGTH).toBe(20);
    expect(sharedPassphraseWarning('twelve chars!')).toBe(
      'this passphrase has 13 characters: anyone who steals one copy of the file can guess it offline, and the iteration count only slows that down. 20 or more characters, or a generated passphrase (`machine admin init --generate` makes one), is much safer',
    );
    expect(sharedPassphraseWarning(NEW)).toBeUndefined();
  });
});

describe('sharedCopyProblem', () => {
  it('names the fix when the iterations are under the target', () => {
    const weak = encryptAdminKey(pair, OLD);
    expect(sharedCopyProblem(weak)).toMatch(/machine admin key reencrypt/);
    expect(sharedCopyProblem(weak)).toContain(String(SHARED_COPY_ITERATIONS));
  });

  it('judges against the minimum it is given, and names that number', () => {
    const file = encryptAdminKey(pair, OLD);
    expect(sharedCopyProblem(file, MIN_ITERATIONS)).toBeUndefined();
    expect(sharedCopyProblem(file, MIN_ITERATIONS + 1)).toContain(String(MIN_ITERATIONS + 1));
  });

  it('is undefined at or above the target', () => {
    expect(sharedCopyProblem({ ...encryptAdminKey(pair, OLD), kdf: { name: 'pbkdf2-sha256', iterations: SHARED_COPY_ITERATIONS, salt: 'x' } })).toBeUndefined();
  });
});

describe('reencryptAdminKey', () => {
  it('opens with the new passphrase only, same key, the requested iterations', () => {
    const before = encryptAdminKey(pair, OLD);
    const after = reencryptAdminKey(before, OLD, NEW, CHEAP);
    expect(after.publicKey).toBe(before.publicKey);
    expect(after.kdf.iterations).toBe(MIN_ITERATIONS);
    expect(after.kdf.salt).not.toBe(before.kdf.salt);
    expect(decryptAdminKey(after, NEW).publicKey).toBe(pair.publicKey);
    expect(() => decryptAdminKey(after, OLD)).toThrow(/wrong passphrase/);
  });

  it('uses the shared target by default', () => {
    // One derivation at the target to encrypt and one to verify it: the only test that pays the full cost.
    const after = reencryptAdminKey(encryptAdminKey(pair, OLD), OLD, NEW);
    expect(after.kdf.iterations).toBe(SHARED_COPY_ITERATIONS);
    expect(sharedCopyProblem(after)).toBeUndefined();
  });

  it('keeps the hint, and refuses one that now contains the new passphrase', () => {
    const before = encryptAdminKey(pair, OLD, { hint: 'the staple phrase' });
    expect(reencryptAdminKey(before, OLD, NEW, CHEAP).hint).toBe('the staple phrase');
    expect(() => reencryptAdminKey(before, OLD, NEW, { ...CHEAP, hint: NEW })).toThrow(/hint contains the passphrase/);
  });

  it('can drop the hint (null) or replace it', () => {
    const before = encryptAdminKey(pair, OLD, { hint: 'the staple phrase' });
    expect(reencryptAdminKey(before, OLD, NEW, { ...CHEAP, hint: null }).hint).toBeUndefined();
    expect(reencryptAdminKey(before, OLD, NEW, { ...CHEAP, hint: 'another one' }).hint).toBe('another one');
  });

  it('a wrong old passphrase fails loudly and produces nothing', () => {
    expect(() => reencryptAdminKey(encryptAdminKey(pair, OLD), 'not the old passphrase at all', NEW, CHEAP)).toThrow(/wrong passphrase/);
  });

  it('accepts a 12-character passphrase, and the SAME passphrase as the old one (new salt, same key)', () => {
    const before = encryptAdminKey(pair, OLD);
    const twelve = reencryptAdminKey(before, OLD, 'twelve chars!', CHEAP);
    expect(decryptAdminKey(twelve, 'twelve chars!').publicKey).toBe(pair.publicKey);
    const same = reencryptAdminKey(before, OLD, OLD, CHEAP);
    expect(same.kdf.salt).not.toBe(before.kdf.salt);
    expect(decryptAdminKey(same, OLD).publicKey).toBe(pair.publicKey);
  });

  it('refuses a new passphrase under the general minimum', () => {
    expect(() => reencryptAdminKey(encryptAdminKey(pair, OLD), OLD, 'short one 1', CHEAP)).toThrow(/at least 12/);
  });

  it('refuses iterations outside the bounds the unlock reads', () => {
    const before = encryptAdminKey(pair, OLD);
    expect(() => reencryptAdminKey(before, OLD, NEW, { iterations: MIN_ITERATIONS - 1 })).toThrow(/iterations/);
    expect(() => reencryptAdminKey(before, OLD, NEW, { iterations: MAX_ITERATIONS + 1 })).toThrow(/iterations/);
  });

  it('never puts a passphrase in an error', () => {
    for (const run of [() => reencryptAdminKey(encryptAdminKey(pair, OLD), 'not the old passphrase at all', NEW, CHEAP), () => reencryptAdminKey(encryptAdminKey(pair, OLD), OLD, 'short but valid 12', CHEAP)]) {
      try {
        run();
        throw new Error('expected a failure');
      } catch (e) {
        const text = (e as Error).message;
        for (const secret of [OLD, NEW, 'not the old passphrase at all', 'short but valid 12']) expect(text).not.toContain(secret);
      }
    }
  });
});
