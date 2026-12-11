import { describe, expect, it } from 'vitest';
import { consequenceText, renewalConsequenceText, untilPhrase } from './allowDialogText.js';

// The sentence of consequence says what EVERY trusted peer may do, byte for byte, and until when.

describe('allowDialogText', () => {
  it('untilPhrase turns the words of a lifetime into the end of the sentence', () => {
    expect(untilPhrase('permanent, until you remove it')).toBe('until you remove it');
    expect(untilPhrase('allowed once')).toBe('once (the next matching call, from any peer, uses it up)');
    expect(untilPhrase('allowed 3 times')).toBe('3 times');
    expect(untilPhrase('until Monday')).toBe('until Monday');
  });

  it('names the machine and whether the entry is exact or generic', () => {
    expect(consequenceText('box', 'once', false)).toBe('Every trusted peer may then run exactly this command on box once.');
    expect(consequenceText('box', 'once', true)).toBe('Every trusted peer may then run any command of this form on box once.');
  });

  it('a renewal says the counter starts again', () => {
    expect(renewalConsequenceText('box', 'ls', 'once')).toContain('its counter starts again');
  });
});
