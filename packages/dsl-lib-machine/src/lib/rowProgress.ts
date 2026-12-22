import type { BadgeVariant } from '@wadeck-app/dsl-ui';
import { noConfirmationMessage, stepsOf, summaryOf, type ProgressRecord } from './allowProgress.js';
import { offlineDetails, offlineLine } from './deliverySummary.js';
import { isTechnical } from './loadFailure.js';

// What the ROW of the Requests page (variant B) says of an Allow, from the same record as the old progress card (allowProgress.ts), in the words of #334:
//   running        a word in the State cell (Signing, Delivering, Installing, Releasing), nothing else
//   done           the row leaves, a toast of at most 8 words says it
//   not-delivered  signed, the target is offline: State "Not delivered", ONE plain line, Retry delivery, the rest in Details
//   failed         State says which step, ONE plain line (the cause when it is plain), the rest in Details
// A line never holds an address, a port, a flag or a command (peerFailureWording conventions): those are in `details`.

export type RowProgressKind = 'running' | 'done' | 'not-delivered' | 'failed';

export interface RowProgress {
  kind: RowProgressKind;
  /** The word of the State cell. */
  label: string;
  variant: BadgeVariant;
  /** ONE plain sentence under the command, only when the person has something to read or do. */
  line?: string;
  /** The technical detail, one line each, for the Details fold. */
  details: string[];
  /** The signature or the post failed and nothing was installed: Allow again is offered. */
  retryable: boolean;
}

const RUNNING_WORD = { signed: 'Signing', delivered: 'Delivering', installs: 'Installing', released: 'Releasing' } as const;

/** `label: cause` when the cause is short and plain, else `label. See Details.` (the cause is in the details either way). */
const lineOf = (label: string, cause: string | undefined): string => (cause !== undefined && !isTechnical(cause) && cause.length <= 100 ? `${label}: ${cause}` : `${label}. See Details.`);

export function rowProgressOf(record: ProgressRecord, now: number): RowProgress {
  const summary = summaryOf(record, now);
  const name = record.machineName;
  const base = { details: [] as string[], retryable: false };
  if (record.timedOut) {
    return { ...base, kind: 'failed', label: 'Not confirmed', variant: 'danger', line: `${name} did not confirm the release.`, details: [noConfirmationMessage(name)] };
  }
  if (record.result !== undefined && record.result.delivery === 'offline') {
    return { ...base, kind: 'not-delivered', label: 'Not delivered', variant: 'warning', line: offlineLine(record.result), details: offlineDetails(record.result) };
  }
  if (summary.succeeded) {
    return { ...base, kind: 'done', label: 'Allowed', variant: 'success' };
  }
  if (summary.tone === 'danger') {
    const label = summary.text === 'Signing failed' ? 'Not signed' : summary.text === 'Delivery failed' ? 'Not delivered' : summary.text;
    return {
      kind: 'failed',
      label,
      variant: 'danger',
      line: lineOf(label, summary.cause),
      details: [...(summary.cause !== undefined ? [summary.cause] : []), ...(summary.auditNote !== undefined ? [summary.auditNote.text] : [])],
      retryable: summary.retryable,
    };
  }
  const active = stepsOf(record, now).find((s) => s.state === 'active');
  return { ...base, kind: 'running', label: RUNNING_WORD[active?.id ?? 'signed'], variant: 'primary' };
}

const TOAST_COMMAND_WORDS = 5;
const TOAST_COMMAND_CHARS = 40;

/** The toast of an Allow: "Allowed df -h on midgard2", 8 words at most, one line (a long command is cut). With the signed lifetime (the label of the "Allow for" dropdown) it ends "for 15 min": the command gives way. */
export function toastText(command: string, machine: string, lifetime?: string): string {
  const suffix = lifetime === undefined ? '' : ` for ${lifetime}`;
  const budget = Math.max(1, TOAST_COMMAND_WORDS - (suffix === '' ? 0 : suffix.trim().split(/\s+/).length));
  const words = command.split(/\s+/).filter((w) => w !== '');
  let shown = words.slice(0, budget).join(' ');
  let cut = words.length > budget;
  if (shown.length > TOAST_COMMAND_CHARS) {
    shown = shown.slice(0, TOAST_COMMAND_CHARS);
    cut = true;
  }
  return `Allowed ${shown}${cut ? '...' : ''} on ${machine}${suffix}`;
}
