import type { Json } from './canonical.js';
import { ID_PATTERN, UUID_V4 } from './document.js';
import { signDocument, verifyDocument } from './signed.js';

// The signed `carry-ack` (carriers.md 3.5, decision 191, T-162): the ADDRESSEE tells carriers it holds a verified document, so they can drop their copy.
// Signed with the identity key of the addressee over canonical {v, id, to, outcome, exp}. Never produced for a refusal: a tampered copy must not make
// carriers drop the genuine one. Pure: no I/O.

export const CARRY_ACK_DOMAIN = 'machine/carry-ack/v1';
/** The only outcomes that are acknowledged: the document VERIFIED. `refused`, `waiting`, `deferred` are never acked. */
export const CARRY_ACK_OUTCOMES = ['installed', 'already-installed', 'superseded'] as const;
export type CarryAckOutcome = (typeof CARRY_ACK_OUTCOMES)[number];

export interface CarryAckBody {
  id: string;
  to: string;
  outcome: CarryAckOutcome;
  /** The `expiresAt` of the document: the ack is kept until then. */
  exp: number;
}

export interface CarryAck extends CarryAckBody {
  v: 1;
  /** Ed25519 identity-key signature of the addressee, unpadded base64url. */
  sig: string;
}

const FIELDS = ['v', 'id', 'to', 'outcome', 'exp', 'sig'];
const isOutcome = (x: unknown): x is CarryAckOutcome => (CARRY_ACK_OUTCOMES as readonly unknown[]).includes(x);

function bodyProblem(b: Partial<Record<keyof CarryAckBody, unknown>>): string | undefined {
  if (typeof b.id !== 'string' || !ID_PATTERN.test(b.id)) {
    return 'id must be a document id (22 characters of unpadded base64url)';
  }
  if (typeof b.to !== 'string' || !UUID_V4.test(b.to)) {
    return 'to must be the addressee uuid (lowercase, version 4)';
  }
  if (b.outcome === 'refused') {
    return 'a refused document is never acknowledged (a tampered copy must not make carriers drop the genuine one)';
  }
  if (!isOutcome(b.outcome)) {
    return `outcome must be one of ${CARRY_ACK_OUTCOMES.join(', ')}`;
  }
  if (typeof b.exp !== 'number' || !Number.isSafeInteger(b.exp) || b.exp <= 0) {
    return 'exp must be the document expiry as a positive integer of epoch seconds';
  }
  return undefined;
}

const signedBody = (b: CarryAckBody): Json => ({ v: 1, id: b.id, to: b.to, outcome: b.outcome, exp: b.exp });

/** Builds the ack. Throws (with the cause) on a refusal outcome or a malformed field: the caller has a bug, not the network. */
export function buildCarryAck(body: CarryAckBody, identityPrivateKeyPkcs8: Uint8Array): CarryAck {
  const problem = bodyProblem(body);
  if (problem) {
    throw new Error(`carry-ack: cannot build: ${problem}`);
  }
  return { v: 1, id: body.id, to: body.to, outcome: body.outcome, exp: body.exp, sig: signDocument(CARRY_ACK_DOMAIN, signedBody(body), identityPrivateKeyPkcs8) };
}

export type ParsedCarryAck = { ok: true; ack: CarryAck } | { ok: false; message: string };

/** Shape only (strict fixed fields); the signature is checked by `verifyCarryAck`. */
export function parseCarryAck(value: unknown): ParsedCarryAck {
  const fail = (m: string): ParsedCarryAck => ({ ok: false, message: `carry-ack: ${m}` });
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return fail('an ack must be an object');
  }
  const m: Record<string, unknown> = Object.fromEntries(Object.entries(value));
  for (const key of Object.keys(m)) if (!FIELDS.includes(key)) {
    return fail(`unknown field "${key}"`);
  }
  for (const key of FIELDS) if (!(key in m)) {
    return fail(`missing field "${key}"`);
  }
  if (m['v'] !== 1) {
    return fail('v must be 1');
  }
  const problem = bodyProblem(m);
  if (problem) {
    return fail(problem);
  }
  if (typeof m['sig'] !== 'string' || m['sig'].length === 0 || m['sig'].length > 128) {
    return fail('sig must be a base64url string of at most 128 characters');
  }
  return { ok: true, ack: { v: 1, id: m['id'] as string, to: m['to'] as string, outcome: m['outcome'] as CarryAckOutcome, exp: m['exp'] as number, sig: m['sig'] } };
}

export type CarryAckVerdict =
  | { status: 'verified'; ack: CarryAck }
  /** The carrier holds no registration for `to`: nothing can be said, the copy stays until expiry. NEVER treat as accepted. */
  | { status: 'unverifiable'; message: string }
  | { status: 'invalid'; message: string };

/** `identityKeyOf(uuid)` returns the identity public key of the registration this machine holds for `uuid`, or undefined. */
export function verifyCarryAck(value: unknown, identityKeyOf: (uuid: string) => string | undefined): CarryAckVerdict {
  const parsed = parseCarryAck(value);
  if (!parsed.ok) {
    return { status: 'invalid', message: `${parsed.message}: the ack is ignored, the document stays held until it expires` };
  }
  const { ack } = parsed;
  const key = identityKeyOf(ack.to);
  if (key === undefined) {
    return { status: 'unverifiable', message: `carry-ack for document ${ack.id}: this machine holds no registration for ${ack.to}, so the ack cannot be verified and is ignored; the copy stays until it expires` };
  }
  if (!verifyDocument(CARRY_ACK_DOMAIN, signedBody(ack), key, ack.sig)) {
    return { status: 'invalid', message: `carry-ack for document ${ack.id}: the signature is not the identity key of ${ack.to}, so the ack is ignored and the copy stays until it expires` };
  }
  return { status: 'verified', ack };
}
