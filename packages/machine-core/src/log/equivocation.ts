import { verifyAccepted, type SignedAccepted } from './accepted.js';
import type { Ballot } from './ballot.js';

// Equivocation = the same voter signed accepted(slot, ballot) for two different values. It proves ONE thing: that machine lost or ignored its persisted state.
// It does NOT prove intent (an honest machine restoring an old backup produces it). The consequence is the same: that identity stops voting (re-enrol).
// Reaction (stop counting its votes, status line, admin re-enrol) is the caller's: this class only detects and keeps the proof.

export type EquivocationResult =
  | { kind: 'ok' }
  | { kind: 'invalid'; message: string }
  | { kind: 'equivocation'; voter: string; slot: number; ballot: Ballot; first: SignedAccepted; second: SignedAccepted; message: string };

export class EquivocationDetector {
  private readonly seen = new Map<string, SignedAccepted>();

  constructor(private readonly resolveKey: (id: string) => string | undefined) {}

  observe(signed: SignedAccepted): EquivocationResult {
    if (!verifyAccepted(signed, this.resolveKey)) {
      return { kind: 'invalid', message: 'accepted refused: malformed, unknown signer, or invalid signature (an unverifiable message proves nothing and is never recorded)' };
    }
    const b = signed.body;
    const key = `${b.by}\0${b.slot}\0${b.ballot.counter}\0${b.ballot.proposer}`;
    const first = this.seen.get(key);
    if (first === undefined) {
      this.seen.set(key, signed);
      return { kind: 'ok' };
    }
    if (first.body.valueHash === b.valueHash) {
      return { kind: 'ok' };
    }
    return {
      kind: 'equivocation',
      voter: b.by,
      slot: b.slot,
      ballot: b.ballot,
      first,
      second: signed,
      message: `machine ${b.by} signed two different values for slot ${b.slot} at ballot ${b.ballot.counter}/${b.ballot.proposer}: it lost or ignored its persisted state (disk loss, restored backup, copied identity). Intent is not proven. Stop counting its votes, keep both signatures as proof, and re-enrol it under a new identity (admin step)`,
    };
  }
}
