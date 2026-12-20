import type { PreparedSet } from './allowSetFlow.js';
import { lifetimeInput, lifetimeWords, type LifetimeChoice } from './lifetimeChoice.js';

/** One use, chosen by the owner: the lifetime the signature form of a set carries (it shows no lifetime of its own). */
export const ONCE_CHOICE: LifetimeChoice = { kind: 'once', customKind: 'duration', customText: '' };

/** The time left of a set, as the card of the set says it (from hours down to seconds). */
export const setLeftText = (seconds: number): string => (seconds <= 0 ? 'expired' : seconds >= 3600 ? `${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} min left` : seconds >= 60 ? `${Math.floor(seconds / 60)} min ${seconds % 60} s left` : `${seconds} s left`);

const entriesText = (count: number): string => `${count} ${count === 1 ? 'entry' : 'entries'}`;

/** Where the lifetime of the prepared entries comes from: the caller's hints and/or the lifetime the owner chose (said apart, so the owner knows who decided what). */
export function setLifetimeSentence(prepared: PreparedSet, choice: LifetimeChoice, nowSeconds: number): string {
  const parts: string[] = [];
  if (prepared.fromHint > 0) parts.push(`the lifetime the caller asked for, for ${prepared.fromHint} ${prepared.fromHint === 1 ? 'entry' : 'entries'} (asked by the caller, not decided by you; each entry shows it)`);
  if (prepared.chosen > 0) {
    const r = lifetimeInput(choice);
    parts.push(`${r.ok ? lifetimeWords(r.limits(nowSeconds), nowSeconds) : 'the lifetime you entered'}, chosen by you, for ${entriesText(prepared.chosen)}`);
  }
  return parts.join('; ');
}

/** `1 entry`, `2 entries and 1 alias`, `3 aliases`: what one Allow of a set signs (an alias is ticked alone like an entry, D-alias-as-entry-row). Nothing: an empty text. */
export function setAllowWhat(entries: number, aliases: number): string {
  return [entries > 0 ? `${entries} ${entries === 1 ? 'entry' : 'entries'}` : '', aliases > 0 ? `${aliases} ${aliases === 1 ? 'alias' : 'aliases'}` : ''].filter((p) => p !== '').join(' and ');
}
