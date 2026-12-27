import type { Json } from '../canonical.js';
import { signDocument, verifyDocument } from '../signed.js';
import type { Ballot } from './ballot.js';

// Signed `accepted(slot, ballot, hash v)`: the only signed message of the log (crash-fault model).
// Promises are plain on purpose (justification at accept is DEFERRED): a compromised enrolled machine can lie in a promise and break safety until it is revoked.
// Same signer pattern as `signAppMessageAck` (appMessage.ts:201): own domain string, identity key of the voter.

export const ACCEPTED_DOMAIN = 'machine/ordered-log-accepted/v1';

export interface AcceptedBody {
  v: 1;
  slot: number;
  ballot: Ballot;
  valueHash: string;
  /** The voter: the signer. */
  by: string;
}

export interface SignedAccepted {
  body: AcceptedBody;
  signature: string;
}

export function signAccepted(body: Omit<AcceptedBody, 'v'>, voterPrivateKeyPkcs8: Uint8Array): SignedAccepted {
  const full: AcceptedBody = { v: 1, slot: body.slot, ballot: { counter: body.ballot.counter, proposer: body.ballot.proposer }, valueHash: body.valueHash, by: body.by };
  return { body: full, signature: signDocument(ACCEPTED_DOMAIN, full as unknown as Json, voterPrivateKeyPkcs8) };
}

export function verifyAcceptedSignature(body: AcceptedBody, signature: string, publicKey: string): boolean {
  return verifyDocument(ACCEPTED_DOMAIN, body as unknown as Json, publicKey, signature);
}

/** True when `signed` is well formed and the signature matches the key registered for `body.by`. */
export function verifyAccepted(signed: unknown, resolveKey: (id: string) => string | undefined): signed is SignedAccepted {
  if (typeof signed !== 'object' || signed === null) {
    return false;
  }
  const s = signed as { body?: Partial<AcceptedBody>; signature?: unknown };
  const b = s.body;
  if (b === undefined || typeof b !== 'object' || b === null || typeof s.signature !== 'string') {
    return false;
  }
  if (b.v !== 1 || !Number.isSafeInteger(b.slot) || typeof b.valueHash !== 'string' || typeof b.by !== 'string') {
    return false;
  }
  if (typeof b.ballot !== 'object' || b.ballot === null || !Number.isSafeInteger(b.ballot.counter) || typeof b.ballot.proposer !== 'string') {
    return false;
  }
  const key = resolveKey(b.by);
  if (key === undefined) {
    return false;
  }
  return verifyAcceptedSignature(b as AcceptedBody, s.signature, key);
}
