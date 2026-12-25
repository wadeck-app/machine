import type { SignedAccepted } from './accepted.js';
import type { Ballot } from './ballot.js';
import type { DecisionCertificate } from './certificate.js';
import type { SlotValue } from './slotValue.js';

// In-memory message shapes of the per-slot protocol. Wire frames are block L2 (not built).

export interface PrepareMsg {
  slot: number;
  ballot: Ballot;
}
export interface AcceptMsg {
  slot: number;
  ballot: Ballot;
  value: SlotValue;
}

export type RefusalReason = 'not-a-voter' | 'previous-not-decided' | 'bad-index' | 'bad-prev' | 'at-skew' | 'at-not-monotone' | 'duplicate-proposal' | 'invalid-command';
export interface Refusal {
  kind: 'refuse';
  slot: number;
  reason: RefusalReason;
  cause: string;
  fix: string;
}
export interface Nack {
  kind: 'nack';
  slot: number;
  /** The highest ballot this voter promised: the proposer retries above it. */
  promised: Ballot;
}
/** A decided slot answers any prepare or accept with its decision. */
export interface DecidedReply {
  kind: 'decided';
  slot: number;
  certificate: DecisionCertificate;
  value: SlotValue;
}
export interface PromiseReply {
  kind: 'promise';
  slot: number;
  ballot: Ballot;
  by: string;
  /** The value accepted at the highest ballot, if any (PLAIN, not signed: crash-fault model). */
  accepted?: { ballot: Ballot; value: SlotValue };
}
export interface AcceptedReply {
  kind: 'accepted';
  accepted: SignedAccepted;
}

export type PrepareReply = PromiseReply | Nack | DecidedReply | Refusal;
export type AcceptReply = AcceptedReply | Nack | DecidedReply | Refusal;
