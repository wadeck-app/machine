import { printable } from '@wadeck-app/machine-core';
import type { DirectCode } from './directDelivery.js';
import type { DistributionReport, Recipient } from './distribute.js';

// The per-machine view of a distribution report, for the Candidacies page (admin-ui.md, "Approve from the page"): the page shows one short line per machine and keeps
// the raw CLI text (`formatDistribution`, untouched) in a collapsed "Details". Same report, so the two cannot disagree.

/**
 * `delivered`: the machine took every document straight over the peer channel. `inbox`: the relay holds them, the machine installs them at its next check. `offline`: no relay
 * keeps the documents and the machine cannot be reached now: the decision is signed and recorded here, the machine does not have it yet, and a retry while it is online delivers
 * it (not a failure). `failed`: not stored anywhere.
 */
export type DeliveryState = 'delivered' | 'inbox' | 'offline' | 'failed';

/** Why: `direct` (peer channel), `inbox` (no peer channel in use), a `DirectCode` (the peer channel failed, the inbox took over), `not-stored` (a document failed) or `not-attempted` (the run stopped before it). */
export type DeliveryCode = 'direct' | 'inbox' | DirectCode | 'not-stored' | 'not-attempted';

export interface DeliveryMachine {
  uuid: string;
  name: string;
  state: DeliveryState;
  code: DeliveryCode;
  /** ONE short reason, never the cause text of an error (that stays in the raw report). */
  reason: string;
  /** The cause of a refusal, an older build, an incompatible answer or a document not stored: one line, at most 200 characters, never the content of a document. Absent when `reason` says it all (offline, waiting). */
  cause?: string;
  /** ONE next action; `nothing to do` when there is none. Commands are in backticks. */
  next: string;
  /** The machines that SAID they hold a document for it, then `this machine` (carriers.md WP-12). A claim: the target applies it when it comes back and signs an acknowledgement. Absent when nobody holds one. */
  heldBy?: string[];
}

const MAX_CAUSE = 200;

/** One line of at most 200 printable characters (the cause of a refusal travels from another machine: it is shown, never trusted). */
function causeOf(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return printable(line, MAX_CAUSE - 3).slice(0, MAX_CAUSE);
}

const NOTHING = 'nothing to do';
const BY_ITSELF = `installs by itself when it is back, ${NOTHING}`;

/**
 * One entry per recipient, in the order given. A machine is `failed` when any of its documents was not stored, `inbox` when at least one document went through the
 * relay (or when no peer channel was used at all), `delivered` when every document it received was taken directly. After an aborted run, a machine without any trace
 * of delivery was never attempted: it is reported as failed (the retry is safe), never as delivered.
 */
export function deliveryMachines(report: DistributionReport, recipients: Recipient[], retry: string): DeliveryMachine[] {
  return recipients.map((to): DeliveryMachine => {
    const base = { uuid: to.uuid, name: to.name };
    const failure = report.failures.find((f) => f.toUuid === to.uuid);
    if (failure !== undefined) {
      return { ...base, state: 'failed', code: 'not-stored', reason: 'documents not stored', ...(failure.message.trim() !== '' ? { cause: causeOf(failure.message) } : {}), next: `run \`${retry}\`` };
    }
    // No relay (relay-free.md section 10): nothing holds the documents of a machine that could not be dialled, so it is NOT "waiting in the relay inbox": it does not have them yet.
    const offline = (report.offline ?? []).find((o) => o.toUuid === to.uuid);
    if (offline !== undefined) {
      return {
        ...base,
        state: 'offline',
        code: 'unreachable',
        reason: 'signed and recorded here, not delivered yet',
        ...(offline.cause.trim() !== '' ? { cause: causeOf(offline.cause) } : {}),
        next: `${to.name} cannot be reached. It gets the documents when you press Retry delivery, or run \`${retry}\`, while it is online`,
      };
    }
    const names = [...new Set((report.held ?? []).filter((h) => h.toUuid === to.uuid).flatMap((h) => h.by))];
    const heldBy = names.length > 0 ? { heldBy: [...names, 'this machine'] } : {};
    const fallback = (report.fallbacks ?? []).find((f) => f.toUuid === to.uuid);
    if (fallback !== undefined) {
      return { ...base, state: 'inbox', ...inboxAfterDirect(fallback.code, to.name, retry), ...(CAUSE_CODES.has(fallback.code) && fallback.cause.trim() !== '' ? { cause: causeOf(fallback.cause) } : {}), ...heldBy };
    }
    // No relay and no direct answer, but other machines said they hold it: not applied until the target signs an acknowledgement (a claim is not proof).
    if (names.length > 0) {
      return { ...base, state: 'offline', code: 'unreachable', reason: `held by ${[...names, 'this machine'].join(', ')} (reported by them): not applied until it signs an acknowledgement`, next: `${to.name} applies it when it is back, nothing to do (Retry delivery or \`${retry}\` also sends it again)`, ...heldBy };
    }
    const tookDirectly = (report.direct ?? []).some((d) => d.toUuid === to.uuid) || (report.noticeDirectNames ?? []).includes(to.name);
    if (tookDirectly) {
      return { ...base, state: 'delivered', code: 'direct', reason: 'took the documents directly', next: NOTHING };
    }
    if (report.aborted) {
      return { ...base, state: 'failed', code: 'not-attempted', reason: 'not attempted', next: `fix the relay access (see Details), then run \`${retry}\`` };
    }
    return { ...base, state: 'inbox', code: 'inbox', reason: 'waiting in the relay inbox', next: `installs by itself at its next check, ${NOTHING}` };
  });
}

/** The codes whose reason is not self-explanatory: the machine ANSWERED, and what it said is the cause. */
const CAUSE_CODES = new Set<DirectCode>(['refused', 'peer-too-old', 'unexpected-answer']);

function inboxAfterDirect(code: DirectCode, name: string, retry: string): Pick<DeliveryMachine, 'code' | 'reason' | 'next'> {
  switch (code) {
    case 'unreachable':
    case 'no-answer':
      return { code, reason: 'offline', next: BY_ITSELF };
    case 'unknown-peer':
      return { code, reason: 'no direct address known', next: BY_ITSELF };
    case 'peer-too-old':
      return { code, reason: 'runs an older build', next: `run \`machine cli update\` on ${name}, then \`${retry}\`` };
    case 'refused':
      return { code, reason: 'refused the documents', next: `fix the cause (see Details), then run \`${retry}\`` };
    case 'unexpected-answer':
      return { code, reason: 'runs an incompatible version', next: `run \`machine cli update\` on ${name} and on this machine, then \`${retry}\`` };
  }
}
