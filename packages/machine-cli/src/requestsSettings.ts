import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REQUESTS_SETTINGS_FILE, parseRequestsSettings, type RequestsSettings } from '@wadeck-app/machine-core';

/** <configDir>/requests-settings.json (decision 212); throws with the file and the fix when it exists and is not valid. */
export function readRequestsSettings(configDir: string): RequestsSettings {
  const file = join(configDir, REQUESTS_SETTINGS_FILE);
  return parseRequestsSettings(existsSync(file) ? readFileSync(file, 'utf8') : undefined, file);
}
