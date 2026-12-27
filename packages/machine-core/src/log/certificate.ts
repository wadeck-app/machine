import { verifyAccepted, verifyAcceptedSignature, type AcceptedBody, type SignedAccepted } from './accepted.js';
import { compareBallots, type Ballot } from './ballot.js';
import { hashSlotValue, majority, checkVotingSet, type SlotValue } from './slotValue.js';

// Decision certificate of slot i: signatures of a strict majority of the voting set over (i, ballot, hash v), same ballot and value.
// Verifiable by anyone holding the directory (public keys) and the voting set: no state of the log needed.

export interface DecisionCertificate {
  readonly slot: number;
  readonly ballot: Ballot;
  readonly valueHash: string;
  readonly signatures: readonly { readonly by: string; readonly signature: string }[];
}

export type CertificateFailure = 'malformed' | 'value-mismatch' | 'duplicate-signer' | 'not-in-voting-set' | 'bad-signature' | 'short';
export type CertificateResult = { ok: true; signers: string[] } | { ok: false; reason: CertificateFailure; message: string };

export interface CertificateContext {
  /** Voting set of the certified slot (an input: block 9 derives it from markers). */
  votingSet: readonly string[];
  /** Registered identity public key of a machine, or undefined when this machine does not know it. */
  resolveKey: (id: string) => string | undefined;
  /** When given, the certificate must certify exactly this value. */
  value?: SlotValue;
}

const bad = (reason: CertificateFailure, message: string): CertificateResult => ({ ok: false, reason, message });

export function verifyCertificate(cert: unknown, ctx: CertificateContext): CertificateResult {
  const c = cert as Partial<DecisionCertificate> | null;
  if (
    typeof c !== 'object' || c === null || !Number.isSafeInteger(c.slot) || typeof c.valueHash !== 'string' || !Array.isArray(c.signatures) ||
    typeof c.ballot !== 'object' || c.ballot === null || !Number.isSafeInteger(c.ballot.counter) || typeof c.ballot.proposer !== 'string'
  ) {
    return bad('malformed', 'certificate refused: expected { slot, ballot, valueHash, signatures[] }; the sender may run another build: `machine cli update`');
  }
  const slot = c.slot as number;
  const votingSet = checkVotingSet(ctx.votingSet, slot);
  if (ctx.value !== undefined && hashSlotValue(ctx.value) !== c.valueHash) {
    return bad('value-mismatch', `certificate of slot ${slot} certifies another value than the one given: the value was altered, or the certificate belongs to another slot`);
  }
  const seen = new Set<string>();
  const signers: string[] = [];
  for (const s of c.signatures) {
    if (typeof s !== 'object' || s === null || typeof s.by !== 'string' || typeof s.signature !== 'string') {
      return bad('malformed', `certificate of slot ${slot} refused: a signature entry is not { by, signature }`);
    }
    if (seen.has(s.by)) {
      return bad('duplicate-signer', `certificate of slot ${slot} refused: machine ${s.by} signed twice (a duplicate cannot add to the count): it was built or altered wrongly`);
    }
    seen.add(s.by);
    if (!votingSet.includes(s.by)) {
      return bad('not-in-voting-set', `certificate of slot ${slot} refused: machine ${s.by} is not in the voting set [${votingSet.join(', ')}] of that slot`);
    }
    const key = ctx.resolveKey(s.by);
    const body: AcceptedBody = { v: 1, slot, ballot: { counter: c.ballot.counter, proposer: c.ballot.proposer }, valueHash: c.valueHash, by: s.by };
    if (key === undefined || !verifyAcceptedSignature(body, s.signature, key)) {
      return bad('bad-signature', `certificate of slot ${slot} refused: the signature of ${s.by} is invalid (forged, altered, signed for another slot or ballot, or ${s.by} is not registered here: check the admin documents of this machine)`);
    }
    signers.push(s.by);
  }
  const needed = majority(votingSet.length);
  if (signers.length < needed) {
    return bad('short', `certificate of slot ${slot} refused: ${signers.length} valid signatures, ${needed} needed (strict majority of ${votingSet.length} voters)`);
  }
  return { ok: true, signers };
}

export interface BuildCertificateInput {
  slot: number;
  ballot: Ballot;
  valueHash: string;
  accepteds: readonly SignedAccepted[];
  votingSet: readonly string[];
  resolveKey: (id: string) => string | undefined;
}

/** Collects the valid, distinct `accepted` of the voting set for exactly (slot, ballot, hash). Replies for another ballot or value are ignored; a certificate is returned only with a strict majority. */
export function buildCertificate(input: BuildCertificateInput): { ok: true; certificate: DecisionCertificate } | { ok: false; reason: CertificateFailure; message: string } {
  const picked = new Map<string, string>();
  for (const a of input.accepteds) {
    if (!verifyAccepted(a, input.resolveKey)) {
      continue;
    }
    const b = a.body;
    if (b.slot !== input.slot || b.valueHash !== input.valueHash || compareBallots(b.ballot, input.ballot) !== 0) {
      continue;
    }
    if (!input.votingSet.includes(b.by) || picked.has(b.by)) {
      continue;
    }
    picked.set(b.by, a.signature);
  }
  const certificate: DecisionCertificate = {
    slot: input.slot,
    ballot: { counter: input.ballot.counter, proposer: input.ballot.proposer },
    valueHash: input.valueHash,
    signatures: [...picked].map(([by, signature]) => ({ by, signature })),
  };
  const r = verifyCertificate(certificate, { votingSet: input.votingSet, resolveKey: input.resolveKey });
  return r.ok ? { ok: true, certificate } : { ok: false, reason: r.reason, message: r.message };
}
