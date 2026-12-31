// MACH-198: what is waiting for the owner's approval is listed by `machine requests --full`, a command family apart from `machine policy`.
import { requestsAnswer } from './requestsView.js';
import { splitOldRefusals } from '@wadeck-app/machine-core';
import { readRequestsSettings } from './requestsSettings.js';
// Every text that names an allow command says so with these words, so that nobody has to know the command exists.

export const REQUESTS_FULL = 'machine requests --full';

/** The row of `machine status`: the count, then the command that lists them with the allow command of each. */
export function requestsWaitingText(n: number): string {
  return `${n} request${n === 1 ? '' : 's'} waiting: ${REQUESTS_FULL}`;
}

/** The sentence for a caller-side refusal and the errors that send the owner to an allow command: where the rest of the waiting requests is. */
export function seeWaiting(machine: string): string {
  return `on ${machine}, \`${REQUESTS_FULL}\` lists everything that waits, with the allow command of each`;
}

/**
 * The count of `machine status`: held requests plus refused ones that the policy does not allow now (same data as `machine requests`, read from the audit log; read-only).
 * A log that cannot be read is a warning with its fix, never a silent 0 and never a failing status.
 */
export function waitingRequests(configDir: string, nowSeconds: number): { count: number } | { warn: string } {
  try {
    const a = requestsAnswer(configDir, {}, nowSeconds);
    if (!a.initialized) {
      return { count: 0 };
    }
    if (!a.ok) {
      return { warn: `[warn] the waiting requests cannot be counted: ${a.message}. \`${REQUESTS_FULL}\` shows the cause` };
    }
    // Old refusals are not counted (decision 212), like in the list itself.
    return { count: a.summary.waiting.length + splitOldRefusals(a.summary, nowSeconds, readRequestsSettings(configDir).refusedKeepDays).pendingTotal };
  } catch (e) {
    return { warn: `[warn] the waiting requests cannot be counted: ${(e as Error).message}. \`${REQUESTS_FULL}\` shows the cause` };
  }
}
