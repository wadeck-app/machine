import { ICONS, LOCKED_ICONS } from './manifest.js';

export { LOCKED_ICONS };

// The toolbar icon says the lock state: the normal coloured icon when the key is unlocked, a grey copy otherwise (locked, or not paired: nothing to unlock).
// Pure: the worker glue only applies the result with chrome.action.setIcon / setTitle.


export interface LockAppearance {
  path: Record<string, string>;
  title: string;
}

export function lockAppearance(unlocked: boolean, version: string): LockAppearance {
  if (typeof unlocked !== 'boolean') {
    throw new Error(`lockAppearance: unlocked must be a boolean, got ${typeof unlocked}`);
  }
  return { path: unlocked ? ICONS : LOCKED_ICONS, title: `Machine signer ${version}: ${unlocked ? 'unlocked' : 'locked'}` };
}
