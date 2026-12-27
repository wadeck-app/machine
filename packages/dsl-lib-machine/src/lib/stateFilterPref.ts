import type { StyleStorage } from './allowStyle.js';
import type { StateFilter } from './requestsTable.js';

// The status chip (All / Waiting / Refused) of the Requests table, kept in this browser like Safer mode and the Allow lifetime. The search text is NOT kept (a typed query
// left behind hides rows with no visible cause). Never silent: an unreadable or foreign value, or a storage that refuses, is reported.

export const STATE_FILTER_KEY = 'machine:requests:stateFilter';
const LABELS: Record<StateFilter, string> = { all: 'All', waiting: 'Waiting', refused: 'Refused' };
const known = (v: string): v is StateFilter => Object.hasOwn(LABELS, v);
const labelList = Object.values(LABELS).join(', ');

/** `fallback` is the default of the page, used when nothing valid is stored. */
export function readStateFilter(storage: StyleStorage, fallback: StateFilter): { state: StateFilter; problem?: string } {
  let raw: string | null;
  try {
    raw = storage.getItem(STATE_FILTER_KEY);
  } catch (e) {
    return { state: fallback, problem: `the browser storage cannot be read (${(e as Error).message}): the filter is ${LABELS[fallback]} and is not remembered; allow site data for this page in the browser settings` };
  }
  if (raw === null) {
    return { state: fallback };
  }
  if (known(raw)) {
    return { state: raw };
  }
  return { state: fallback, problem: `the stored filter "${raw.slice(0, 20)}" is not one of ${labelList}: ${LABELS[fallback]} is used; pick a chip to replace it` };
}

/** Undefined when stored; else the sentence to show. */
export function writeStateFilter(storage: StyleStorage, state: StateFilter): string | undefined {
  try {
    storage.setItem(STATE_FILTER_KEY, state);
    return undefined;
  } catch (e) {
    return `the browser storage refused the choice (${(e as Error).message}): the filter is kept for this page only; allow site data for this page in the browser settings`;
  }
}
