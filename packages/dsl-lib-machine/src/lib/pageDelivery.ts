import { dedupeReport, isDeliveryMachine, type DeliveryMachine } from './approvalResult.js';
import { isWaiting, type DistributionLike } from './deliveryOutcome.js';
import type { DeliveryAnswer } from './deliveryRetry.js';

// What the dialogs of the actions that send documents after a signature (rename, network aliases) keep of the delivery: the sentence of what was done, the machines as the
// daemon answered, the raw report. What the dialog SAYS of it is lib/deliveryOutcome.ts (same words and same structure as approve and revoke).

export interface PageDistribution extends DistributionLike {
  /** `delivered`: every machine took its document or the relay inbox holds it. `partial`: the daemon delivered what it could and names the rest. `none`: nobody to tell. */
  status: 'delivered' | 'partial' | 'none';
  /** The raw report in the words of the CLI (behind "Show details"), without the lines it repeats; for `partial` it names the exact retry command. */
  text: string;
  /** The machines whose documents wait in the relay inbox (no direct connection when sent). */
  waiting: number;
}

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** True when the answer of the module has the structure of a delivery (the list of machines included): an older module or daemon has not. */
export function hasDeliveryShape(answer: unknown): answer is Record<string, unknown> & { text: { out: string; err: string }; failed: boolean; machines: DeliveryMachine[] } {
  return isObject(answer) && isObject(answer['text']) && typeof answer['text']['out'] === 'string' && typeof answer['text']['err'] === 'string' && typeof answer['failed'] === 'boolean' && Array.isArray(answer['machines']) && answer['machines'].every(isDeliveryMachine);
}

/**
 * The report of the daemon as a dialog keeps it. `said` is the sentence in front of the outcome (what was done), `buildNotes` the documents the page could not build
 * (they stay failures: only a signature can make them).
 */
export function distributionOf(answer: DeliveryAnswer, said: string, retry: string, buildNotes: string[], standsNote: string): PageDistribution {
  const { machines } = answer;
  const stands = buildNotes.length > 0 && !answer.failed ? [standsNote] : [];
  const lines = [answer.text.out.trimEnd(), ...buildNotes, answer.text.err.trimEnd(), ...stands].filter((l) => l !== '');
  const text = dedupeReport(lines.join('\n'));
  const failed = answer.failed || buildNotes.length > 0;
  const waiting = machines.filter(isWaiting).length;
  if (machines.length === 0 && !failed) {
    return { status: 'none', text, machines, said, waiting: 0, retryCommand: retry };
  }
  return { status: failed ? 'partial' : 'delivered', text, machines, said, waiting, retryCommand: retry };
}
