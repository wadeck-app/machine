import { lifeWord } from '@wadeck-app/machine-core/src/lifeStatus.js';
import { parseDeliveryFailure, type DeliveryFailureView } from '@wadeck-app/machine-core/src/deliveryFailure.js';
import type { BadgeVariant } from '@wadeck-app/dsl-ui';
import { noConfirmationMessage, stepsOf, summaryOf, type ProgressRecord } from './allowProgress.js';
import { offlineDetails, offlineFailure, offlineLine } from './deliverySummary.js';
import { isTechnical } from './loadFailure.js';

// What the ROW of the Requests page (variant B) says of an Allow, from the same record as the old progress card (allowProgress.ts), in the words of #334:
//   running        a word in the State cell (Signing, Delivering, Installing, Releasing), nothing else
//   done           the row leaves, a toast of at most 8 words says it
//   not-delivered  signed, the policy is NOT in force on the target (offline, asleep, refused, stale-base, relay): State "Not delivered", ONE plain line with the cause, the next step, the action that
//                  can work in that state (machine-core deliveryFailure.ts, one table); the rest in Details
//   failed         State "Failed" (or "Denied"), ONE plain line with the cause; a technical cause is shown in place under it, never only behind "See Details"
// The words are the ones of machine-core lifeStatus.ts (the CLI prints the same).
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
  /** What to do next, one sentence (a not-delivered row, or a failure that has advice). */
  next?: string;
  /** The technical cause, shown in place under the line when the line could not carry it. */
  cause?: string;
  /** The row of the delivery-failure table (machine-core): the line, the next step and the action of a policy that is signed and not in force. */
  delivery?: DeliveryFailureView;
}

const RUNNING_WORD = { signed: 'Signing', delivered: 'Delivering', installs: 'Installing', released: 'Releasing' } as const;

const STEP_WORD: Record<string, string> = { 'Signing failed': 'signing', 'Delivery failed': 'delivering' };

/** `Failed: cause` when the cause is short and plain; else `Failed while <step>.` and the cause itself is shown in place (RowProgress.cause). */
const failedLine = (cause: string | undefined, step: string): { line: string; cause?: string } =>
  cause !== undefined && !isTechnical(cause) && cause.length <= 100 ? { line: `${lifeWord('failed')}: ${cause}` } : { line: `${lifeWord('failed')} while ${step}.`, ...(cause !== undefined ? { cause } : {}) };

export function rowProgressOf(record: ProgressRecord, now: number): RowProgress {
  const summary = summaryOf(record, now);
  const name = record.machineName;
  const base = { details: [] as string[], retryable: false };
  if (record.timedOut) {
    return { ...base, kind: 'failed', label: lifeWord('failed'), variant: 'danger', line: `${lifeWord('failed')}: ${name} did not confirm the release.`, details: [noConfirmationMessage(name)] };
  }
  if (record.result !== undefined && record.result.delivery === 'offline') {
    const delivery = offlineFailure(record.result);
    return { ...base, kind: 'not-delivered', label: lifeWord('not-delivered'), variant: 'warning', line: offlineLine(record.result), next: delivery.next, delivery, details: offlineDetails(record.result) };
  }
  if (summary.succeeded) {
    return { ...base, kind: 'done', label: 'Allowed', variant: 'success' };
  }
  if (summary.tone === 'danger') {
    // The signature held, the daemon answered with an error that says the policy is NOT in force on the target: a delivery failure, with its own line, next step and action.
    const failure = record.failed !== undefined && summary.text === 'Delivery failed' ? parseDeliveryFailure(record.failed) : undefined;
    if (failure !== undefined) {
      return {
        kind: 'not-delivered',
        label: lifeWord('not-delivered'),
        variant: 'warning',
        line: failure.line,
        next: failure.next,
        delivery: failure,
        details: [`Cause: ${failure.cause}`, ...(failure.kind === 'stale-base' ? ['Nothing is kept: the refused policy was dropped from the pending list of this machine.'] : [`Pending: version ${failure.version} is signed here and not yet confirmed by ${failure.machine}.`]), ...(failure.command !== undefined ? [failure.command] : []), ...(summary.auditNote !== undefined ? [summary.auditNote.text] : [])],
        retryable: failure.action.kind === 'allow-again',
      };
    }
    const denied = record.hold?.state === 'ended' && record.hold.outcome === 'denied';
    const step = STEP_WORD[summary.text] ?? 'releasing';
    const plain = denied ? { line: `${lifeWord('denied')}: nothing ran` } : failedLine(summary.cause, step);
    return {
      kind: 'failed',
      label: lifeWord(denied ? 'denied' : 'failed'),
      variant: 'danger',
      line: plain.line,
      ...(plain.cause !== undefined ? { cause: plain.cause } : {}),
      details: [...(summary.cause !== undefined ? [summary.cause] : []), ...(summary.auditNote !== undefined ? [summary.auditNote.text] : [])],
      retryable: summary.retryable,
    };
  }
  const active = stepsOf(record, now).find((s) => s.state === 'active');
  return { ...base, kind: 'running', label: RUNNING_WORD[active?.id ?? 'signed'], variant: 'primary' };
}

/** The line above the table for an Allow whose failure the row does not show (a refused row, a batch): the SAME sentence as the row when the failure is a delivery one, else the generic one with the message. */
export function failureBannerText(command: string, machine: string, message: string): string {
  const failure = parseDeliveryFailure(message);
  return failure !== undefined ? `${failure.line}. ${failure.next}` : `Allow of ${command} on ${machine} failed: ${message}`;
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
