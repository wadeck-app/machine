import { createHash } from 'node:crypto';
import { canonicalize, type Json } from '../canonical.js';

// The value decided at one slot: `{ index, prev, at, command }` (ordered-log.md section 4). Pure.
// `command` is the slot-free command signed by its ORIGIN machine (`sig`, commandSignature.ts, MACH-280); the voter checks it through the injected `checkCommand`, not here.
// A proposer that relays or adopts a command keeps it unchanged, so `sig` verifies on every machine.

export type LogCommand = { proposalId: string; [key: string]: Json };

export interface SlotValue {
  readonly index: number;
  /** Hash of the decided slot value at index-1; slot 1 uses the hash of the genesis anchor. */
  readonly prev: string;
  /** Proposer time (epoch seconds), bounded by every accepting voter, monotone in log order: NOT a certified clock. */
  readonly at: number;
  readonly command: LogCommand;
}

export const SLOT_VALUE_DOMAIN = 'machine/ordered-log-slot-value/v1';

export function hashSlotValue(v: SlotValue): string {
  const text = canonicalize({ index: v.index, prev: v.prev, at: v.at, command: v.command } as unknown as Json);
  return createHash('sha256').update(`${SLOT_VALUE_DOMAIN}\0${text}`).digest('hex');
}

/** Strict majority of the voting set: floor(N/2)+1 (D-P1b). */
export function majority(votingSetSize: number): number {
  if (!Number.isSafeInteger(votingSetSize) || votingSetSize < 1) {
    throw new Error(`majority: the voting set must have at least one machine, got ${votingSetSize}: the caller passed an empty voting set`);
  }
  return Math.floor(votingSetSize / 2) + 1;
}

/** Voting set as an input: sorted, unique, non-empty (the markers of block 9 will produce it). */
export function checkVotingSet(set: readonly string[], slot: number): readonly string[] {
  if (set.length === 0 || new Set(set).size !== set.length) {
    throw new Error(`voting set of slot ${slot} must be non-empty and without duplicates, got [${set.join(', ')}]`);
  }
  return set;
}
