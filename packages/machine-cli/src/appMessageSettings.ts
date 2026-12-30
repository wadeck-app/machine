import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEDUPE_MAX_ENTRIES, isRecord } from '@wadeck-app/machine-core';

// <configDir>/app-message-settings.json: local settings of the incoming messages from other machines. Owner-written, unsigned, strict: a damaged file is an error.

export interface AppMessageSettings {
  /** Ids of already handled incoming messages remembered at most (app-message-handled.json); a full register refuses new messages. */
  maxHandledMessageIds: number;
}

const MAX_IDS = 1_000_000;

export function readAppMessageSettings(configDir: string): AppMessageSettings {
  const file = join(configDir, 'app-message-settings.json');
  if (!existsSync(file)) {
    return { maxHandledMessageIds: DEDUPE_MAX_ENTRIES };
  }
  const unusable = (why: string): Error => new Error(`${file} cannot be used (${why}). Expected {"v": 1, "maxHandledMessageIds": <1 to ${MAX_IDS}>}: fix it, or delete it to go back to the default (${DEDUPE_MAX_ENTRIES})`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw unusable((e as Error).message);
  }
  if (!isRecord(raw) || raw['v'] !== 1) {
    throw unusable('"v" must be 1');
  }
  const unknown = Object.keys(raw).find((k) => k !== 'v' && k !== 'maxHandledMessageIds');
  if (unknown !== undefined) {
    throw unusable(`unknown field "${unknown}"`);
  }
  const max = raw['maxHandledMessageIds'] ?? DEDUPE_MAX_ENTRIES;
  if (typeof max !== 'number' || !Number.isInteger(max) || max < 1 || max > MAX_IDS) {
    throw unusable('"maxHandledMessageIds" is out of range');
  }
  return { maxHandledMessageIds: max };
}
