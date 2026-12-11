import type { StyleStorage } from './allowStyle.js';
import type { CallerAsk } from './callerAsk.js';
import { BATCH_LIFETIME_MORE_OPTIONS, BATCH_LIFETIME_OPTIONS, choiceOfBatchOption } from './lifetimeChoice.js';
import { cardFlags } from './quickAllow.js';

// The lifetime the Allow icon of a row signs with: ONE choice for the page (the dropdown "Allow for" in the header of the tables), kept in this browser like the Allow style and
// Safer mode. The options are those of the batch bar (no other duration). Never silent: an unreadable or foreign value, or a storage that refuses, is reported.

export const ALLOW_LIFETIME_KEY = 'machine:requests:allowLifetime';
/** The lifetime the dialog started from for a request somebody waits for: one call. */
export const DEFAULT_ALLOW_LIFETIME = 'once';

// From the shortest to the longest, the same ids and labels as the batch bar (its buttons, then its More... menu).
const ORDER = ['once', '15m', '1h', '1d', '7d', '30d', 'permanent'];
const BATCH = [...BATCH_LIFETIME_OPTIONS, ...BATCH_LIFETIME_MORE_OPTIONS];

export const ALLOW_LIFETIME_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [...BATCH]
  .sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id))
  .map((o) => ({ value: o.id, label: o.label }));

const known = (id: string): boolean => ALLOW_LIFETIME_OPTIONS.some((o) => o.value === id);
const DEFAULT_LABEL = ALLOW_LIFETIME_OPTIONS.find((o) => o.value === DEFAULT_ALLOW_LIFETIME)?.label ?? DEFAULT_ALLOW_LIFETIME;

export function readAllowLifetime(storage: StyleStorage): { id: string; problem?: string } {
  let raw: string | null;
  try {
    raw = storage.getItem(ALLOW_LIFETIME_KEY);
  } catch (e) {
    return { id: DEFAULT_ALLOW_LIFETIME, problem: `the browser storage cannot be read (${(e as Error).message}): the Allow lifetime is ${DEFAULT_LABEL} and is not remembered` };
  }
  if (raw === null) {
    return { id: DEFAULT_ALLOW_LIFETIME };
  }
  if (known(raw)) {
    return { id: raw };
  }
  return { id: DEFAULT_ALLOW_LIFETIME, problem: `the stored Allow lifetime "${raw.slice(0, 20)}" is not one of ${ALLOW_LIFETIME_OPTIONS.map((o) => o.label).join(', ')}: ${DEFAULT_LABEL} is used; pick one to replace it` };
}

/** Undefined when stored; else the sentence to show. An id that is not an option is a bug of the caller: it throws. */
export function writeAllowLifetime(storage: StyleStorage, id: string): string | undefined {
  if (!known(id)) {
    throw new Error(`The Allow lifetime "${id}" is not offered. Known: ${ALLOW_LIFETIME_OPTIONS.map((o) => o.value).join(', ')}.`);
  }
  try {
    storage.setItem(ALLOW_LIFETIME_KEY, id);
    return undefined;
  } catch (e) {
    return `the browser storage refused the choice (${(e as Error).message}): the Allow lifetime is kept for this page only`;
  }
}

/**
 * Why the Allow icon of a row must NOT sign at once, one short reason each (empty: it signs). Only in Safer mode with the key unlocked in this page (a locked key asks the
 * passphrase, which is the explicit step): the lifetime chosen in the dropdown, and what the caller asked for.
 */
export function rowAllowFlags(input: { saferMode: boolean; unlocked: boolean; lifetimeId: string; ask?: CallerAsk }): string[] {
  if (!input.saferMode || !input.unlocked) {
    return [];
  }
  return cardFlags(choiceOfBatchOption(input.lifetimeId), input.ask);
}
