import { encodeBase64url } from './base64url.js';
import type { Json } from './canonical.js';
import { signBody, type AdminSigner, type SignedBody } from './signed.js';

// The `policy-read` request of the page (policy-read-from-target.md): the admin machine asks a target for the signed policy it enforces NOW, so that a change is built on
// the target's real version and never on a copy held here. Read-only, signed with the ADMIN key in the browser (the module backend and the daemon only forward it). Same document
// as machine-core policyRead.ts (domain, fields, lifetime), checked against its verifier in policyRead.test.ts.

export const POLICY_READ_DOMAIN = 'machine/policy-read/v1';
/** The target accepts at most 60 seconds between issue and expiry. */
export const POLICY_READ_LIFETIME_SECONDS = 30;
export const POLICY_READ_MAX_LIFETIME_SECONDS = 60;

export interface PolicyReadBody {
  v: 1;
  id: string;
  nonce: string;
  /** The machine that sends the frame: the one this page runs on (the target checks it against the connection). */
  source: string;
  target: string;
  issuedAt: number;
  expiresAt: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function newPolicyReadBody(input: { source: string; target: string; now: number }): PolicyReadBody {
  if (!UUID.test(input.source)) {
    throw new Error('policy-read: source must be the uuid of this machine');
  }
  if (!UUID.test(input.target)) {
    throw new Error('policy-read: target must be the uuid of the machine to read');
  }
  const nonce = new Uint8Array(16);
  crypto.getRandomValues(nonce);
  return { v: 1, id: crypto.randomUUID(), nonce: encodeBase64url(nonce), source: input.source, target: input.target, issuedAt: input.now, expiresAt: input.now + POLICY_READ_LIFETIME_SECONDS };
}

export function signPolicyRead(body: PolicyReadBody, adminPrivateKey: AdminSigner): Promise<SignedBody<PolicyReadBody>> {
  return signBody(POLICY_READ_DOMAIN, body as unknown as Json, adminPrivateKey) as unknown as Promise<SignedBody<PolicyReadBody>>;
}
