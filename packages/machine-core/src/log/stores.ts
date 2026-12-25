import type { Ballot } from './ballot.js';
import type { DecisionCertificate } from './certificate.js';
import type { SlotValue } from './slotValue.js';

// Persistence behind injected interfaces: the log logic does no I/O. A real implementation MUST make `save` durable (fsync, atomic rename) before it resolves:
// a voter that loses its state (disk loss, restored backup) can contradict its own earlier promise or accept. Detecting that (amnesia) is DEFERRED: only this durability is relied on.

export interface SlotVoterState {
  /** Highest ballot promised at this slot. */
  promised?: Ballot;
  /** Value accepted at the highest accepted ballot. */
  accepted?: { ballot: Ballot; value: SlotValue };
}

export interface VoterStore {
  load(slot: number): Promise<SlotVoterState | undefined>;
  save(slot: number, state: SlotVoterState): Promise<void>;
}

/** The proposer's ballot counter: persisted BEFORE a ballot is used, so a ballot is never reused. */
export interface CounterStore {
  load(): Promise<number>;
  save(counter: number): Promise<void>;
}

export interface DecidedEntry {
  value: SlotValue;
  certificate: DecisionCertificate;
}

/** Decided slots, appended contiguously (`last()` = the decided cursor). */
export interface DecidedStore {
  get(index: number): Promise<DecidedEntry | undefined>;
  put(index: number, entry: DecidedEntry): Promise<void>;
  last(): Promise<number>;
  /** Slot where this proposalId was decided, if any. */
  findProposal(proposalId: string): Promise<number | undefined>;
}

export type ApplyState = 'started' | 'done' | 'failed' | 'skipped' | 'duplicate' | 'in-doubt';
export interface ApplyRecord {
  index: number;
  state: ApplyState;
  cause?: string;
  fix?: string;
  reason?: string;
}

export interface ApplyStore {
  /** The applied cursor. */
  applied(): Promise<number>;
  setApplied(index: number): Promise<void>;
  /** Record of the FIRST slot where a proposalId was applied. */
  record(proposalId: string): Promise<ApplyRecord | undefined>;
  setRecord(proposalId: string, record: ApplyRecord): Promise<void>;
  /** Outcome of one slot that was not run (duplicate). */
  setIndexOutcome(index: number, record: ApplyRecord): Promise<void>;
}
