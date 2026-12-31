import { isRecord } from './isRecord.js';

// Old refusals (decision 212): a refused request whose LAST refusal is older than `refusedKeepDays` is neither listed nor counted by default. Decided on the machine that VIEWS
// (its own setting, its own clock), for its own lists and those of the other machines. A view filter only: nothing is deleted, held requests and allow sets are never concerned.

export const DEFAULT_REFUSED_KEEP_DAYS = 1;
export const MAX_REFUSED_KEEP_DAYS = 3650;
export const REQUESTS_SETTINGS_FILE = 'requests-settings.json';

export class RequestsSettingsError extends Error {}

export interface RequestsSettings {
  refusedKeepDays: number;
}

/**
 * <configDir>/requests-settings.json: `{"v": 1, "refusedKeepDays": 1}`, local and unsigned (it only changes what is shown). `text` undefined: no file, the default.
 * Throws a `RequestsSettingsError` naming the file and the fix for anything else than a valid file.
 */
export function parseRequestsSettings(text: string | undefined, file: string): RequestsSettings {
  if (text === undefined) {
    return { refusedKeepDays: DEFAULT_REFUSED_KEEP_DAYS };
  }
  const unusable = (why: string): RequestsSettingsError =>
    new RequestsSettingsError(`${file} cannot be used (${why}). Fix: correct it ({"v": 1, "refusedKeepDays": <1..${MAX_REFUSED_KEEP_DAYS}>}) or delete the file to go back to the default (${DEFAULT_REFUSED_KEEP_DAYS} day)`);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw unusable('not valid JSON');
  }
  if (!isRecord(raw)) {
    throw unusable('not an object');
  }
  const unknown = Object.keys(raw).find((key) => key !== 'v' && key !== 'refusedKeepDays');
  if (unknown !== undefined) {
    throw unusable(`unknown field "${unknown}"`);
  }
  if (raw['v'] !== 1) {
    throw unusable('field "v" must be 1');
  }
  const days = raw['refusedKeepDays'] ?? DEFAULT_REFUSED_KEEP_DAYS;
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > MAX_REFUSED_KEEP_DAYS) {
    throw unusable(`field "refusedKeepDays" must be a whole number from 1 to ${MAX_REFUSED_KEEP_DAYS}`);
  }
  return { refusedKeepDays: days };
}

/** THE rule, used by every front-end: both times in epoch seconds of the SAME clock. */
export function isOldRefusal(lastRefusedAt: number, now: number, keepDays: number): boolean {
  return now - lastRefusedAt > keepDays * 86_400;
}

/**
 * The refused groups of one machine without the old ones. `pending` is newest first and may be cut (`pendingTotal` counts all): once one listed group is old, every group beyond
 * the cut is older. `clockOffset`: seconds to add to the times of a peer to put them on the clock of `now`.
 */
export function splitOldRefusals<T extends { lastSeen: number }>(list: { pending: readonly T[]; pendingTotal: number }, now: number, keepDays: number, clockOffset = 0): { pending: T[]; pendingTotal: number; hidden: number } {
  const pending = list.pending.filter((g) => !isOldRefusal(g.lastSeen + clockOffset, now, keepDays));
  const pendingTotal = pending.length === list.pending.length ? list.pendingTotal : pending.length;
  return { pending, pendingTotal, hidden: list.pendingTotal - pendingTotal };
}

/** Which notices of other machines are old refusals: a command is judged by its LAST report (machine, peer, shell, command). A held notice never is. `hidden` counts commands. */
export function oldRefusalNotices<T extends { state: string; machine: string; peer: string; shell: string; command: string; receivedAt: number }>(notices: readonly T[], now: number, keepDays: number): { isOld: (n: T) => boolean; hidden: number } {
  const key = (n: T): string => `${n.machine}\u0000${n.peer}\u0000${n.shell}\u0000${n.command}`;
  const last = new Map<string, number>();
  for (const n of notices) {
    if (n.state === 'refused') {
      last.set(key(n), Math.max(last.get(key(n)) ?? 0, n.receivedAt));
    }
  }
  const old = new Set([...last].filter(([, at]) => isOldRefusal(at, now, keepDays)).map(([k]) => k));
  return { isOld: (n) => n.state === 'refused' && old.has(key(n)), hidden: old.size };
}
