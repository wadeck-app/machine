import type { CarryAckOutcome } from './carryAck.js';

// Which result of the document applier is acknowledged to carriers (carriers.md D-C14). A carrier drops its only copy on a verified ack, so a false ack loses the document.

/** Results that mean "not in force here (yet)": never acked, the carriers keep their copy. */
const NEVER_ACKED = ['deferred', 'waiting', 'refused', 'unverified', 'unopenable', 'error', 'not-enrolled', 'blocked'] as const;

/**
 * The outcome to sign in a `carry-ack` for an applier result, or undefined when nothing is acked. `replayed`: the id was already handled here (shared
 * handled set, D-C15), the effect is in force and no installer ran. Throws on an unknown status: a new applier status must be classified here, never guessed.
 */
export function carryAckOutcomeOf(status: string, options: { replayed?: boolean } = {}): CarryAckOutcome | undefined {
  if (status === 'installed' || status === 'already-installed') {
    return options.replayed ? 'superseded' : status;
  }
  if ((NEVER_ACKED as readonly string[]).includes(status)) {
    return undefined;
  }
  throw new Error(`carryAckOutcomeOf: unknown applier status "${status}": classify it in machine-core/src/carryAckOutcome.ts (acked or never acked) before it can be carried`);
}
