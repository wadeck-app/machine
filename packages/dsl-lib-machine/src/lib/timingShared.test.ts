import * as shared from '@wadeck-app/machine-webcrypto';
import { describe, expect, it } from 'vitest';
import { DEFAULT_KEEP, KEEP_CHOICES, formatCountdown } from './adminKeyHolder.js';
import * as chip from './keyChipTime.js';

// ONE copy of the timing (spec browser-signer-extension.md E1-1): the page and the extension both use machine-webcrypto/src/signer. These are import tests: if one
// of them fails, somebody copied code back into the page instead of importing it.

describe('the page timing IS the shared timing', () => {
  it('the choices of the key chip are the shared presets (same object, same order)', () => {
    expect(KEEP_CHOICES).toBe(shared.KEEP_PRESETS);
    expect(DEFAULT_KEEP).toBe(shared.DEFAULT_KEEP);
  });

  it('the countdown is the shared one', () => {
    expect(formatCountdown).toBe(shared.formatCountdown);
  });

  it('every export of the page keyChipTime is the shared function or constant', () => {
    const names = ['WARN_BELOW_MS', 'KEY_TIME_CHARS', 'formatKeyTime', 'isWarning', 'msUntilNextChange', 'spokenCountdown'] as const;
    for (const n of names) expect(chip[n], n).toBe(shared[n]);
    expect(Object.keys(chip).sort()).toEqual([...names].sort());
  });

  it('the protocol list of the extension messages is the values of the page choices', () => {
    expect([...shared.KEEP_CHOICES]).toEqual(KEEP_CHOICES.map((c) => c.value));
  });
});
