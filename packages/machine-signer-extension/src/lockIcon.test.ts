import { describe, expect, it } from 'vitest';
import { LOCKED_ICONS, lockAppearance } from './lockIcon.js';
import { ICONS } from './manifest.js';

describe('lockAppearance', () => {
  it('unlocked: the normal coloured icons and the unlocked tooltip', () => {
    expect(lockAppearance(true, '2026.12.19-415-06297457')).toEqual({ path: ICONS, title: 'Machine signer 2026.12.19-415-06297457: unlocked' });
  });

  it('locked (or not paired): the muted icons and the locked tooltip', () => {
    expect(lockAppearance(false, '2026.12.19-415-06297457')).toEqual({ path: LOCKED_ICONS, title: 'Machine signer 2026.12.19-415-06297457: locked' });
  });

  it('the locked set has the same four sizes as the normal one, with other files', () => {
    expect(Object.keys(LOCKED_ICONS)).toEqual(Object.keys(ICONS));
    for (const [size, path] of Object.entries(LOCKED_ICONS)) {
      expect(path).toMatch(/\.png$/);
      expect(path).not.toBe(ICONS[size]);
    }
  });

  it('refuses a non boolean state (no silent "locked")', () => {
    expect(() => lockAppearance(undefined as unknown as boolean, '1')).toThrow(/unlocked must be a boolean/);
  });
});
