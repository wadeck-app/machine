// "Deny" on a request refused earlier (nobody waits for it) HIDES the row from the Requests page: a view filter kept in this browser, per machine of the page, like
// "Clear history" (clearedHistory.ts). Nothing is signed, nothing is sent, the audit log is never touched; blocking a command is a separate, signed deny list.
// A hidden request that is asked AGAIN later (its last-seen time is newer than the one stored) is shown again. Never silent: what the storage cannot do is a `problem` line.

const KEY_PREFIX = 'machine:requests:refusedHidden:';
const FIX = 'allow site data for this page in the browser settings';

export const hiddenRequestsKey = (machineUuid: string): string => `${KEY_PREFIX}${machineUuid}`;

/** The part of `Storage` this uses. */
export interface HiddenStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Hidden request key -> epoch seconds of its last sighting when it was hidden (0: the time was not known). */
export type HiddenMap = Readonly<Record<string, number>>;

/** What identifies a refused request: the machine that refused it, who asked, the shell and the command. */
export const hiddenKey = (r: { machine: string; peer: string; shell: string; command: string }): string => JSON.stringify([r.machine, r.peer, r.shell, r.command]);

export function readHidden(storage: HiddenStorage, machineUuid: string): { hidden: HiddenMap; problem?: string } {
  let raw: string | null;
  try {
    raw = storage.getItem(hiddenRequestsKey(machineUuid));
  } catch (e) {
    return { hidden: {}, problem: `the browser storage cannot be read (${(e as Error).message}): the hidden requests are not remembered; ${FIX}` };
  }
  if (raw === null) {
    return { hidden: {} };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { hidden: {}, problem: 'the stored hidden requests are not valid JSON: every refused request is shown; press Deny on a refused request to hide it again' };
  }
  const entries = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? Object.entries(parsed) : undefined;
  if (entries === undefined || entries.some(([, v]) => typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0)) {
    return { hidden: {}, problem: 'the stored hidden requests are not the expected list: every refused request is shown; press Deny on a refused request to hide it again' };
  }
  return { hidden: Object.fromEntries(entries as Array<[string, number]>) };
}

/** Undefined when stored (an empty map removes the entry); else the sentence to show. */
export function writeHidden(storage: HiddenStorage, machineUuid: string, hidden: HiddenMap): string | undefined {
  try {
    if (Object.keys(hidden).length === 0) {
      storage.removeItem(hiddenRequestsKey(machineUuid));
    } else {
      storage.setItem(hiddenRequestsKey(machineUuid), JSON.stringify(hidden));
    }
    return undefined;
  } catch (e) {
    return `the browser storage refused the choice (${(e as Error).message}): the requests stay hidden for this page only; ${FIX}`;
  }
}

/** The map with these requests hidden; a request hidden twice keeps the newest time. */
export function hideRequests(hidden: HiddenMap, requests: Array<{ key: string; lastSeenAt: number | undefined }>): HiddenMap {
  const next: Record<string, number> = { ...hidden };
  for (const r of requests) next[r.key] = Math.max(next[r.key] ?? 0, r.lastSeenAt ?? 0);
  return next;
}

/** Hidden until it is asked again: a request seen after the time stored is shown again; one with no known time stays hidden. */
export function isHiddenRequest(hidden: HiddenMap, key: string, lastSeenAt: number | undefined): boolean {
  const stored = hidden[key];
  if (stored === undefined) {
    return false;
  }
  return lastSeenAt === undefined || lastSeenAt <= stored;
}

export const hiddenTotal = (hidden: HiddenMap, requests: Array<{ key: string; lastSeenAt: number | undefined }>): number => requests.filter((r) => isHiddenRequest(hidden, r.key, r.lastSeenAt)).length;
