import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSentSetsData, unusableSentSets, type SentSetsData } from '@wadeck-app/machine-core';
import { withFileLock, writeFileAtomic } from './fsutil.js';

// <configDir>/sent-sets.json: the sets of commands THIS machine asked other machines for (MACH-250), written before the peer is reached so a sleeping peer never hides them from
// the Requests page. Same conventions as allow-sets.json: bounded (50), atomic at 0600, a damaged file refused loudly with the fix. NO secret and nothing that grants a right.

export const sentSetsFile = (configDir: string): string => join(configDir, 'sent-sets.json');

/** Every record. No file: none. A damaged file stops the caller (the error names the file and the fix). */
export function readSentSets(configDir: string): SentSetsData {
  const file = sentSetsFile(configDir);
  if (!existsSync(file)) {
    return { v: 1, sent: [] };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw unusableSentSets('not valid JSON');
  }
  return parseSentSetsData(raw);
}

/** One atomic read-change-write. `changed: false` writes nothing. */
export function transactSentSets<T>(configDir: string, change: (data: SentSetsData) => { data: SentSetsData; changed: boolean; result: T }): T {
  const file = sentSetsFile(configDir);
  return withFileLock(file, () => {
    const outcome = change(readSentSets(configDir));
    if (outcome.changed) {
      writeFileAtomic(file, `${JSON.stringify(parseSentSetsData(outcome.data))}\n`, 0o600);
    }
    return outcome.result;
  });
}
