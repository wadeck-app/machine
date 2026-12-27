import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { withFileLock, writeFileAtomic } from './fsutil.js';
import { getErrorMessage } from '@wadeck-app/machine-core';

// Same shape as UUID_V4 of machine-core document.ts (not exported by the package index).
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// <configDir>/carry-settings.json: the two LOCAL switches of the carriers (carriers.md D-C10, Q1 decided by the user: ON by default on every trusted peer).
//   hold      false = this machine keeps no document for other machines (`carry-stored refused: not-a-carrier`); it still receives its own
//   exclude   machines that this one never hands a document for a THIRD machine to (documents addressed to them are still delivered)
// Public data, unsigned, owner-written (`machine carry`). Nothing a peer sends can change it.

export const carrySettingsFile = (configDir: string): string => join(configDir, 'carry-settings.json');

export class CarrySettingsError extends Error {}

export interface CarrySettings {
  hold: boolean;
  exclude: string[];
  /** False when no file exists (the defaults apply). */
  present: boolean;
}

const unusable = (file: string, why: string): CarrySettingsError =>
  new CarrySettingsError(`${file} cannot be used (${why}): it holds the local carrier switches, nothing secret. Run \`machine carry --reset\` to delete it and go back to the defaults (hold documents for other machines: on, nobody excluded), or fix the field named above`);

/** Throws a `CarrySettingsError` naming the file and the fix when the file exists and is not valid. */
export function readCarrySettings(configDir: string): CarrySettings {
  const file = carrySettingsFile(configDir);
  if (!existsSync(file)) {
    return { hold: true, exclude: [], present: false };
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
  for (const key of Object.keys(o)) if (!['v', 'hold', 'exclude'].includes(key)) {
    throw unusable(file, `unknown field "${key}"`);
  }
  if (o['v'] !== 1) {
    throw unusable(file, 'field "v" must be 1');
  }
  if (typeof o['hold'] !== 'boolean') {
    throw unusable(file, 'field "hold" must be true or false');
  }
  const exclude = o['exclude'];
  if (!Array.isArray(exclude) || !exclude.every((u) => typeof u === 'string' && UUID_V4.test(u))) {
    throw unusable(file, 'field "exclude" must be a list of machine uuids (lowercase, version 4)');
  }
  return { hold: o['hold'], exclude: exclude as string[], present: true };
}

export interface EffectiveCarrySettings {
  hold: boolean;
  exclude: string[];
  /** True when the file could not be read: nothing is handed to a third machine (fail closed). */
  excludeAll: boolean;
  /** The message to show when the file could not be read. */
  problem?: string;
}

/** What the daemon applies: a damaged file means "hold nothing and hand nothing on", with the problem to say (never a silent default). */
export function effectiveCarrySettings(configDir: string): EffectiveCarrySettings {
  try {
    const s = readCarrySettings(configDir);
    return { hold: s.hold, exclude: s.exclude, excludeAll: false };
  } catch (e) {
    if (!(e instanceof CarrySettingsError)) {
      throw e;
    }
    return { hold: false, exclude: [], excludeAll: true, problem: getErrorMessage(e) };
  }
}

export function updateCarrySettings(configDir: string, change: { hold?: boolean; addExclude?: string; removeExclude?: string }): CarrySettings {
  const file = carrySettingsFile(configDir);
  return withFileLock(file, () => {
    const current = readCarrySettings(configDir);
    let exclude = current.exclude;
    if (change.addExclude !== undefined && !exclude.includes(change.addExclude)) {
      exclude = [...exclude, change.addExclude];
    }
    if (change.removeExclude !== undefined) {
      exclude = exclude.filter((u) => u !== change.removeExclude);
    }
    const next = { v: 1, hold: change.hold ?? current.hold, exclude };
    writeFileAtomic(file, `${JSON.stringify(next, null, 2)}\n`, 0o644);
    return { hold: next.hold, exclude, present: true };
  });
}

/** True when there was a file to delete. */
export function clearCarrySettings(configDir: string): boolean {
  const file = carrySettingsFile(configDir);
  return withFileLock(file, () => {
    if (!existsSync(file)) {
      return false;
    }
    rmSync(file);
    return true;
  });
}
