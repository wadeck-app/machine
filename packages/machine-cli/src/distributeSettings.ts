import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// <configDir>/distribute-settings.json: how long `machine distribute ...` waits for the result of a command, and how often it asks. Same shape as
// wake-settings.json (owner-written, unsigned, strict fields, a damaged file is an error and never a silent default).
//   waitSeconds   0..600, default 20 (0 = do not wait: print `queued as <id>` at once)
//   pollMillis    100..5000, default 500

export const DEFAULT_DISTRIBUTE_WAIT_SECONDS = 20;
export const MAX_DISTRIBUTE_WAIT_SECONDS = 600;
export const DEFAULT_DISTRIBUTE_POLL_MILLIS = 500;
export const MIN_DISTRIBUTE_POLL_MILLIS = 100;
export const MAX_DISTRIBUTE_POLL_MILLIS = 5000;

export const distributeSettingsFile = (configDir: string): string => join(configDir, 'distribute-settings.json');

export class DistributeSettingsError extends Error {}

export interface DistributeSettings {
  waitSeconds: number;
  pollMillis: number;
}

const unusable = (file: string, why: string): DistributeSettingsError =>
  new DistributeSettingsError(`${file} cannot be used (${why}). Fix: correct the field named above ({"v": 1, "waitSeconds": <0..${MAX_DISTRIBUTE_WAIT_SECONDS}>, "pollMillis": <${MIN_DISTRIBUTE_POLL_MILLIS}..${MAX_DISTRIBUTE_POLL_MILLIS}>}) or delete the file to go back to the defaults (${DEFAULT_DISTRIBUTE_WAIT_SECONDS} s, ${DEFAULT_DISTRIBUTE_POLL_MILLIS} ms)`);

/** Throws a `DistributeSettingsError` naming the file and the fix when the file exists and is not valid. */
export function readDistributeSettings(configDir: string): DistributeSettings {
  const file = distributeSettingsFile(configDir);
  const settings: DistributeSettings = { waitSeconds: DEFAULT_DISTRIBUTE_WAIT_SECONDS, pollMillis: DEFAULT_DISTRIBUTE_POLL_MILLIS };
  if (!existsSync(file)) {
    return settings;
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
  for (const key of Object.keys(o)) if (!['v', 'waitSeconds', 'pollMillis'].includes(key)) {
    throw unusable(file, `unknown field "${key}"`);
  }
  if (o['v'] !== 1) {
    throw unusable(file, 'field "v" must be 1');
  }
  const whole = (key: string, min: number, max: number): number | undefined => {
    const v = o[key];
    if (v === undefined) {
      return undefined;
    }
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
      throw unusable(file, `field "${key}" must be a whole number from ${min} to ${max}`);
    }
    return v;
  };
  settings.waitSeconds = whole('waitSeconds', 0, MAX_DISTRIBUTE_WAIT_SECONDS) ?? settings.waitSeconds;
  settings.pollMillis = whole('pollMillis', MIN_DISTRIBUTE_POLL_MILLIS, MAX_DISTRIBUTE_POLL_MILLIS) ?? settings.pollMillis;
  return settings;
}
