import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REQUESTS_SETTINGS_FILE, parseRequestsSettings } from '@wadeck-app/machine-core';

/** `refusedKeepDays` of this machine (decision 212); throws with the file and the fix when requests-settings.json is not valid. */
export function readRefusedKeepDays(configDir: string): number {
  const file = join(configDir, REQUESTS_SETTINGS_FILE);
  return parseRequestsSettings(existsSync(file) ? readFileSync(file, 'utf8') : undefined, file).refusedKeepDays;
}
