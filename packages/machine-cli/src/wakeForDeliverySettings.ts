import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// <configDir>/wake-settings.json: the LOCAL rate limit of the wakes that the daemon makes before delivering a message (D-K5b). Same shape as `carry-settings.json`
// (owner-written, unsigned, strict fields, a damaged file is an error and never a silent default). Nothing a peer sends can change it.
//   wakeRatePerHour   at most this many wake attempts per hour and per target machine (0 = the daemon never wakes). Default 6.

export const DEFAULT_WAKE_RATE_PER_HOUR = 6;
export const MAX_WAKE_RATE_PER_HOUR = 60;

export const wakeDeliverySettingsFile = (configDir: string): string => join(configDir, 'wake-settings.json');

export class WakeDeliverySettingsError extends Error {}

export interface WakeDeliverySettings {
  wakeRatePerHour: number;
  /** False when no file exists (the default applies). */
  present: boolean;
}

const unusable = (file: string, why: string): WakeDeliverySettingsError =>
  new WakeDeliverySettingsError(`${file} cannot be used (${why}): it holds the local wake rate limit, nothing secret. Fix the field named above ({"v": 1, "wakeRatePerHour": <0..${MAX_WAKE_RATE_PER_HOUR}>}) or delete the file to go back to the default (${DEFAULT_WAKE_RATE_PER_HOUR} per hour and per machine)`);

/** Throws a `WakeDeliverySettingsError` naming the file and the fix when the file exists and is not valid. */
export function readWakeDeliverySettings(configDir: string): WakeDeliverySettings {
  const file = wakeDeliverySettingsFile(configDir);
  if (!existsSync(file)) {
    return { wakeRatePerHour: DEFAULT_WAKE_RATE_PER_HOUR, present: false };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw unusable(file, e instanceof SyntaxError ? 'not valid JSON' : `cannot be read: ${(e as Error).message}`);
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw unusable(file, 'not an object');
  }
  const o = raw as Record<string, unknown>;
  for (const key of Object.keys(o)) if (!['v', 'wakeRatePerHour'].includes(key)) {
    throw unusable(file, `unknown field "${key}"`);
  }
  if (o['v'] !== 1) {
    throw unusable(file, 'field "v" must be 1');
  }
  const rate = o['wakeRatePerHour'];
  if (typeof rate !== 'number' || !Number.isInteger(rate) || rate < 0 || rate > MAX_WAKE_RATE_PER_HOUR) {
    throw unusable(file, `field "wakeRatePerHour" must be a whole number from 0 to ${MAX_WAKE_RATE_PER_HOUR}`);
  }
  return { wakeRatePerHour: rate, present: true };
}
