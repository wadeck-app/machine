// "Clear history" of the Requests page is a VIEW filter, never a deletion: the audit log is hash-chained and its archives are never deleted. The marker (epoch
// seconds of the newest row shown when the person cleared) is kept in this browser, per machine, and hides the rows at or before it. Not a secret.
// Never silent: an unreadable value or a storage that refuses is reported with its consequence and fix.

const KEY_PREFIX = 'machine:requests:historyClearedBefore:';
const FIX = 'allow site data for this page in the browser settings';

export const clearedKey = (machineUuid: string): string => `${KEY_PREFIX}${machineUuid}`;

/** The part of `Storage` this uses. */
export interface ClearedStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function readCleared(storage: ClearedStorage, machineUuid: string): { before: number | null; problem?: string } {
  let raw: string | null;
  try {
    raw = storage.getItem(clearedKey(machineUuid));
  } catch (e) {
    return { before: null, problem: `the browser storage cannot be read (${(e as Error).message}): the cleared history is not remembered; ${FIX}` };
  }
  if (raw === null) {
    return { before: null };
  }
  const n = Number(raw);
  if (/^[1-9][0-9]*$/.test(raw) && Number.isSafeInteger(n)) {
    return { before: n };
  }
  return { before: null, problem: `the stored marker "${raw.slice(0, 20)}" is not a time: the whole history is shown; press Clear history to replace it` };
}

/** Undefined when stored (`null` removes the marker); else the sentence to show. */
export function writeCleared(storage: ClearedStorage, machineUuid: string, before: number | null): string | undefined {
  try {
    if (before === null) {
      storage.removeItem(clearedKey(machineUuid));
    } else {
      storage.setItem(clearedKey(machineUuid), String(before));
    }
    return undefined;
  } catch (e) {
    return `the browser storage refused the choice (${(e as Error).message}): the history stays cleared for this page only; ${FIX}`;
  }
}

export const visibleRows = <R extends { at: number }>(rows: R[], before: number | null): R[] => (before === null ? rows : rows.filter((r) => r.at > before));
export const hiddenCount = (rows: Array<{ at: number }>, before: number | null): number => (before === null ? 0 : rows.filter((r) => r.at <= before).length);
