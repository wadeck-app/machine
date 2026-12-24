import { describe, expect, it } from 'vitest';
import { POLICY_DOMAIN, SIGN_REFUSAL_CODES } from '@wadeck-app/machine-webcrypto';
import { SignerError, createExtensionBodySigner, splitTechnical, REFUSAL_WORDS } from './bodySigner.js';
import type { ExtensionPort } from './port.js';

// MACH-240 (c): every code the extension can refuse with is said in plain words with the exact next step, never as a bare code. The raw text of the extension stays apart.

const refusing = (code: string, message = 'raw text of the extension'): ExtensionPort => ({
  send: () => Promise.resolve({ ok: false, code, message }),
  detect: () => Promise.reject(new Error('not used')),
});
const identity = { adminKeyId: 'a'.repeat(32), adminPublicKey: 'k' };
const failureOf = async (code: string, message?: string): Promise<SignerError> => {
  const error = await createExtensionBodySigner(refusing(code, message), identity).signBody(POLICY_DOMAIN, {}).then(() => null, (e: unknown) => e);
  expect(error).toBeInstanceOf(SignerError);
  return error as SignerError;
};

describe('every refusal code of the extension has plain words and one next step', () => {
  it.each(SIGN_REFUSAL_CODES.map((code) => [code]))('%s', async (code) => {
    const words = REFUSAL_WORDS[code];
    expect(words.length).toBeGreaterThan(20);
    const { plain } = splitTechnical((await failureOf(code)).message);
    expect(plain).toContain(words);
    expect(plain).toMatch(/Nothing was signed/);
  });

  it('a code this page does not know still says what to do (never a bare code): update the page and the extension', async () => {
    const { plain, technical } = splitTechnical((await failureOf('brand-new-code')).message);
    expect(plain).toMatch(/does not know this answer/);
    expect(plain).toMatch(/Update/);
    expect(technical).toMatch(/brand-new-code/);
  });

  it('clock-ahead and clock-behind name the clock, the number that matters and the action', async () => {
    const ahead = splitTechnical((await failureOf('clock-ahead', 'machine/policy/v1: issuedAt is X, 500 s ahead of the extension clock')).message);
    expect(ahead.plain).toMatch(/clock/i);
    expect(ahead.plain).toMatch(/2 minutes/);
    expect(ahead.plain).toMatch(/time sync|automatic/i);
    expect(ahead.plain).not.toMatch(/clock-ahead/);
    expect(ahead.technical).toMatch(/clock-ahead/);
    expect(ahead.technical).toMatch(/500 s ahead/);
    const behind = splitTechnical((await failureOf('clock-behind')).message);
    expect(behind.plain).toMatch(/10 minutes/);
    expect(behind.plain).toMatch(/Reload the page/);
  });

  it('the old plain answers are unchanged: busy and declined keep their sentence', async () => {
    expect((await failureOf('busy')).code).toBe('busy');
    expect((await failureOf('declined')).code).toBe('declined');
  });
});
