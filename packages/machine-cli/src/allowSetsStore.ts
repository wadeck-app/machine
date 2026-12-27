import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseAllowSetsData, unusableAllowSets, type AllowSetsData } from '@wadeck-app/machine-core';
import { withFileLock, writeFileAtomic } from './fsutil.js';

// <configDir>/allow-sets.json: the sets of commands other machines asked this one to allow (allow-set-request.md). Unlike a hold, a set has no waiting
// connection and must outlive a restart: so it is a file (the pattern of notices.json). Bounded (50 sets), written atomically at 0600, damaged file
// refused loudly with the fix. NO secret and nothing that grants a right: a set is information that pre-fills an Allow.

export const allowSetsFile = (configDir: string): string => join(configDir, 'allow-sets.json');

/** What the peer service needs of a store: one atomic read-change-write. `changed: false` writes nothing. A damaged file throws with the fix. */
export interface AllowSetStore {
  transact<T>(change: (data: AllowSetsData) => { data: AllowSetsData; changed: boolean; result: T }): T;
}

/** Every stored set. No file: none. A damaged file stops the caller (the error names the file and the fix). */
export function readAllowSets(configDir: string): AllowSetsData {
  const file = allowSetsFile(configDir);
  if (!existsSync(file)) {
    return { v: 1, sets: [] };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw unusableAllowSets('not valid JSON');
  }
  return parseAllowSetsData(raw);
}

export function transactAllowSets<T>(configDir: string, change: (data: AllowSetsData) => { data: AllowSetsData; changed: boolean; result: T }): T {
  const file = allowSetsFile(configDir);
  return withFileLock(file, () => {
    const outcome = change(readAllowSets(configDir));
    if (outcome.changed) {
      writeFileAtomic(file, `${JSON.stringify(parseAllowSetsData(outcome.data))}\n`, 0o600);
    }
    return outcome.result;
  });
}

export const makeAllowSetStore = (configDir: string): AllowSetStore => ({ transact: (change) => transactAllowSets(configDir, change) });

/** Tests: the same contract in memory (the data is validated like a file). */
export function createMemoryAllowSets(initial: AllowSetsData = { v: 1, sets: [] }): AllowSetStore & { read(): AllowSetsData } {
  let data = initial;
  return {
    read: () => data,
    transact(change) {
      const outcome = change(data);
      if (outcome.changed) {
        data = parseAllowSetsData(JSON.parse(JSON.stringify(outcome.data)));
      }
      return outcome.result;
    },
  };
}
