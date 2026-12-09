import { assertAliasesBody } from '../aliases.js';
import { decodeBase64urlAny, decodeBase64urlStrict } from '../base64url.js';
import { DOCUMENT_DOMAIN_V2, POLICY_DOMAIN, REGISTRATION_DOMAIN, REVOCATION_DOMAIN, assertEnvelope, assertPolicyBody, assertRegistrationBody, assertRevocationBody } from '../documents.js';
import { ALIASES_DOMAIN } from '../aliases.js';
import { NOTICE_RECIPIENTS_DOMAIN, assertNoticeRecipientsBody } from '../noticeRecipients.js';
import { REQUESTS_LIST_DOMAIN, REQUESTS_LIST_MAX_LIMIT } from '../requestsList.js';
import type { SignerDomain } from './domains.js';

// The strict shape check of the body of each signer domain. It is the validator the builders already use (the page and the daemon read the same
// rules), plus the two that have no browser validator yet: requests-list, and the sealed envelope of document/v2.

/** What is wrong with a body, and where (`field` is the path the page can look at, always starting with `body`). */
export class BodyProblem extends Error {
  constructor(
    message: string,
    readonly field: string = 'body',
  ) {
    super(message);
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** The peer accepts at most 60 seconds between issue and expiry (machine-core REQUESTS_LIST_MAX_LIFETIME_SECONDS). */
const REQUESTS_LIST_MAX_LIFETIME = 60;
const REQUESTS_LIST_FIELDS = ['v', 'id', 'nonce', 'source', 'target', 'limit', 'issuedAt', 'expiresAt'];

export function assertRequestsListBody(value: unknown): void {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new BodyProblem('requests-list: the body must be an object');
  const r = value as Record<string, unknown>;
  for (const key of Object.keys(r)) if (!REQUESTS_LIST_FIELDS.includes(key)) throw new BodyProblem(`requests-list: unknown field "${key}"`);
  for (const key of REQUESTS_LIST_FIELDS) if (!(key in r)) throw new BodyProblem(`requests-list: missing field "${key}"`);
  if (r.v !== 1) throw new BodyProblem(`requests-list: unsupported version ${String(r.v)} (this build reads version 1): update machine`);
  for (const key of ['id', 'source', 'target']) {
    if (typeof r[key] !== 'string' || !UUID.test(r[key])) throw new BodyProblem(`requests-list: ${key} must be a lowercase UUID`);
  }
  try {
    decodeBase64urlStrict(r.nonce as string, 16, 'nonce');
  } catch (e) {
    throw new BodyProblem(`requests-list: nonce is invalid: ${(e as Error).message}`);
  }
  if (!Number.isSafeInteger(r.limit) || (r.limit as number) < 1 || (r.limit as number) > REQUESTS_LIST_MAX_LIMIT) {
    throw new BodyProblem(`requests-list: limit must be a whole number from 1 to ${REQUESTS_LIST_MAX_LIMIT}`);
  }
  if (!Number.isSafeInteger(r.issuedAt) || (r.issuedAt as number) < 1) throw new BodyProblem('requests-list: issuedAt must be epoch seconds');
  if (!Number.isSafeInteger(r.expiresAt) || (r.expiresAt as number) <= (r.issuedAt as number)) throw new BodyProblem('requests-list: expiresAt must be epoch seconds after issuedAt');
  if ((r.expiresAt as number) - (r.issuedAt as number) > REQUESTS_LIST_MAX_LIFETIME) {
    throw new BodyProblem(`requests-list: it must not live longer than ${REQUESTS_LIST_MAX_LIFETIME} seconds (the peer refuses a longer one)`);
  }
}

/** The envelope as it is signed: the payload is already sealed (`{ sealed }`), the signer cannot read it. */
export function assertSealedDocumentBody(value: unknown): void {
  try {
    assertEnvelope(value);
  } catch (e) {
    throw new BodyProblem((e as Error).message);
  }
  const body = value as { kind: string; payload: unknown };
  if (body.kind === 'admin-key-copy') {
    throw new BodyProblem('document: the browser never signs admin-key-copy documents: they are built by `machine admin share-key` on a machine that holds the encrypted admin key');
  }
  const payload = body.payload;
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new BodyProblem('document: the payload must be { sealed: <text> } (the content sealed to the addressee), not a clear payload', 'body.payload');
  }
  const keys = Object.keys(payload);
  if (keys.length !== 1 || keys[0] !== 'sealed') {
    throw new BodyProblem('document: the payload must hold exactly one field, "sealed" (the content sealed to the addressee)', 'body.payload');
  }
  const sealed = (payload as { sealed: unknown }).sealed;
  try {
    if (typeof sealed !== 'string' || sealed.length === 0) throw new Error('empty');
    decodeBase64urlAny(sealed, 'sealed');
  } catch {
    throw new BodyProblem('document: payload.sealed must be non-empty unpadded base64url text', 'body.payload');
  }
}

/** Throws a BodyProblem (or the Error of the shared validator, wrapped) when the body is not one this domain accepts. */
export function assertBodyForDomain(domain: SignerDomain, body: unknown): void {
  try {
    switch (domain) {
      case POLICY_DOMAIN:
        assertPolicyBody(body);
        return;
      case REGISTRATION_DOMAIN:
        assertRegistrationBody(body);
        return;
      case REVOCATION_DOMAIN:
        assertRevocationBody(body);
        return;
      case ALIASES_DOMAIN:
        assertAliasesBody(body);
        return;
      case NOTICE_RECIPIENTS_DOMAIN:
        assertNoticeRecipientsBody(body);
        return;
      case REQUESTS_LIST_DOMAIN:
        assertRequestsListBody(body);
        return;
      case DOCUMENT_DOMAIN_V2:
        assertSealedDocumentBody(body);
        return;
    }
  } catch (e) {
    if (e instanceof BodyProblem) throw e;
    throw new BodyProblem((e as Error).message);
  }
  throw new BodyProblem(`no validator for the domain ${String(domain)}`);
}
