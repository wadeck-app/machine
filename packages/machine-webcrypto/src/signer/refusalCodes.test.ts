import { describe, expect, it } from 'vitest';
import { REFUSAL_CODES, SIGN_REFUSAL_CODES } from './messages.js';

// MACH-240 (c): the codes the extension answers with are ONE closed list, so a page can prove that every one has words (the page test iterates it).

describe('refusal codes', () => {
  it('the clock bound of the extension has its two codes', () => {
    expect(REFUSAL_CODES).toContain('clock-ahead');
    expect(REFUSAL_CODES).toContain('clock-behind');
  });

  it('a sign refusal is a message refusal or one of the answers of the extension itself, without duplicates', () => {
    expect(SIGN_REFUSAL_CODES).toEqual(expect.arrayContaining([...REFUSAL_CODES, 'declined', 'busy', 'origin-not-allowed', 'not-paired', 'wrong-key', 'internal']));
    expect(new Set(SIGN_REFUSAL_CODES).size).toBe(SIGN_REFUSAL_CODES.length);
  });
});
