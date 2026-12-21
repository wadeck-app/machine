import { describe, expect, it } from 'vitest';
import { setLeftText, setLifetimeSentence, signedBannerText } from './allowSetText.js';
import type { PreparedSet } from './allowSetFlow.js';

const prepared = (fromHint: number, chosen: number): PreparedSet => ({ fromHint, chosen }) as PreparedSet;

describe('setLeftText', () => {
  it.each([
    [0, 'expired'],
    [-5, 'expired'],
    [42, '42 s left'],
    [125, '2 min 5 s left'],
    [3 * 3600 + 120, '3 h 2 min left'],
  ])('%i s is "%s"', (seconds, text) => {
    expect(setLeftText(seconds)).toBe(text);
  });
});

describe('setLifetimeSentence', () => {
  const choice = { kind: 'once', customKind: 'duration', customText: '' } as const;

  it('says the caller asked for it, and that the owner did not decide it', () => {
    expect(setLifetimeSentence(prepared(2, 0), choice, 1000)).toBe('the lifetime the caller asked for, for 2 entries (asked by the caller, not decided by you; each entry shows it)');
  });

  it('says what the owner chose, for how many entries', () => {
    expect(setLifetimeSentence(prepared(0, 1), choice, 1000)).toMatch(/, chosen by you, for 1 entry$/);
  });

  it('joins both origins', () => {
    expect(setLifetimeSentence(prepared(1, 2), choice, 1000)).toMatch(/for 1 entry \(asked by the caller.*\); .*chosen by you, for 2 entries$/);
  });
});

describe('signedBannerText (the line above the table once a batch is signed)', () => {
  it('names what was signed and the machine, short', () => {
    expect(signedBannerText([{ what: '2 entries of "queue remote"', machine: 'thinkcentre' }])).toBe('Signed: 2 entries of "queue remote" on thinkcentre. Waiting for thinkcentre to install the policy...');
  });

  it('several parts: one clause each, the distinct machines named once', () => {
    const text = signedBannerText([{ what: 'sh "ls"', machine: 'a' }, { what: 'sh "pwd"', machine: 'a' }, { what: '1 entry of "s"', machine: 'b' }]);
    expect(text).toBe('Signed: sh "ls" on a; sh "pwd" on a; 1 entry of "s" on b. Waiting for a, b to install the policy...');
  });

  it('an empty list fails loudly instead of printing "Signed: ."', () => {
    expect(() => signedBannerText([])).toThrow(/nothing was signed/i);
  });
});
