import { describe, expect, it } from 'vitest';
import { choiceWords, heldLeftText } from './heldCardText.js';

describe('heldLeftText', () => {
  it.each([
    [0, 'expired'],
    [-3, 'expired'],
    [45, '45 s left'],
    [60, '1 min 0 s left'],
    [125, '2 min 5 s left'],
  ])('%i s is "%s"', (seconds, text) => {
    expect(heldLeftText(seconds)).toBe(text);
  });
});

describe('choiceWords', () => {
  it('says a custom lifetime that cannot be read as still to be entered', () => {
    expect(choiceWords({ kind: 'custom', customKind: 'duration', customText: '' }, 1000)).toBe('for the lifetime you enter');
  });

  it('says a valid choice in words, not as the one that has to be entered', () => {
    expect(choiceWords({ kind: 'once', customKind: 'duration', customText: '' }, 1000)).not.toBe('for the lifetime you enter');
  });
});
