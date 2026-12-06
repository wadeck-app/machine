import { encryptAdminKey } from '@wadeck-app/machine-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { STRONG, newPair } from '../test-support/kit.js';
import { unlockAdminKey } from './adminKey.js';
import { requireEd25519 } from './keys.js';
import { verifyBody } from './signed.js';

// A runtime without Ed25519 in WebCrypto (an older browser) must say so, never look like "invalid signature" or "wrong passphrase" (P-2: every error names the cause and the fix).

const missingEd25519 = () => {
  const real = crypto.subtle.importKey.bind(crypto.subtle);
  vi.spyOn(crypto.subtle, 'importKey').mockImplementation(((format: string, data: unknown, algorithm: unknown, ...rest: unknown[]) => {
    if (algorithm === 'Ed25519') {
      return Promise.reject(new DOMException('Unrecognized name.', 'NotSupportedError'));
    }
    return (real as (...args: unknown[]) => Promise<CryptoKey>)(format, data, algorithm, ...rest);
  }) as typeof crypto.subtle.importKey);
};

afterEach(() => vi.restoreAllMocks());

describe('requireEd25519', () => {
  it('passes on a runtime that has Ed25519', async () => {
    await expect(requireEd25519()).resolves.toBeUndefined();
  });

  it('names the missing algorithm and the fix when importKey refuses Ed25519', async () => {
    missingEd25519();
    const error = await requireEd25519().catch((e: Error) => e);
    expect((error as Error).message).toMatch(/Ed25519/);
    expect((error as Error).message).toMatch(/not supported|does not support/i);
    expect((error as Error).message).toMatch(/update|current/i);
  });
});

describe('a missing Ed25519 is never reported as a bad signature or a wrong passphrase', () => {
  it('verifyBody throws the cause instead of returning false', async () => {
    missingEd25519();
    await expect(verifyBody('machine/test/v1', { body: { a: 1 }, signature: 'A'.repeat(86) }, new Uint8Array(32))).rejects.toThrow(/Ed25519/);
  });

  it('verifyBody still returns false for a malformed key or signature on a runtime that has Ed25519', async () => {
    expect(await verifyBody('machine/test/v1', { body: { a: 1 }, signature: 'not a signature' }, new Uint8Array(32))).toBe(false);
    expect(await verifyBody('machine/test/v1', { body: { a: 1 }, signature: 'A'.repeat(86) }, new Uint8Array(5))).toBe(false);
  });

  it('unlockAdminKey says the runtime lacks Ed25519, not "wrong passphrase or damaged key file"', async () => {
    const file = JSON.stringify(encryptAdminKey(newPair(), STRONG));
    missingEd25519();
    const error = await unlockAdminKey(file, STRONG, { extractable: false }).catch((e: Error) => e);
    expect((error as Error).message).toMatch(/Ed25519/);
    expect((error as Error).message).not.toMatch(/wrong passphrase/);
  });
});
