import { ALIASES_DOMAIN } from '../aliases.js';
import { DOCUMENT_DOMAIN_V2, POLICY_DOMAIN, REGISTRATION_DOMAIN, REVOCATION_DOMAIN } from '../documents.js';
import { NOTICE_RECIPIENTS_DOMAIN } from '../noticeRecipients.js';
import { REQUESTS_LIST_DOMAIN } from '../requestsList.js';

// The closed list of what the signer extension signs for a page (spec browser-signer-extension.md, 4.1 and 5): the seven body domains. There is no
// raw-sign: `pair-secret/v2` and `unlock-check/v1` sign caller-chosen strings, so they are never in this list (a raw endpoint would make the key a
// signing oracle for every domain).
export const SIGNER_DOMAINS = [POLICY_DOMAIN, REGISTRATION_DOMAIN, REVOCATION_DOMAIN, ALIASES_DOMAIN, DOCUMENT_DOMAIN_V2, NOTICE_RECIPIENTS_DOMAIN, REQUESTS_LIST_DOMAIN] as const;

export type SignerDomain = (typeof SIGNER_DOMAINS)[number];

export function isSignerDomain(value: unknown): value is SignerDomain {
  return typeof value === 'string' && (SIGNER_DOMAINS as readonly string[]).includes(value);
}
