import { ALIASES_DOMAIN } from '../aliases.js';
import { DOCUMENT_DOMAIN_V2, POLICY_DOMAIN, REGISTRATION_DOMAIN, REVOCATION_DOMAIN } from '../documents.js';
import { NOTICE_RECIPIENTS_DOMAIN } from '../noticeRecipients.js';
import { POLICY_OP_DOMAIN } from '../policyOp.js';
import { POLICY_READ_DOMAIN } from '../policyRead.js';
import { REQUESTS_LIST_DOMAIN } from '../requestsList.js';

// The closed list of what the signer extension signs for a page (spec browser-signer-extension.md, 4.1 and 5): the nine body domains. There is no
// raw-sign: `pair-secret/v2` and `unlock-check/v1` sign caller-chosen strings, so they are never in this list (a raw endpoint would make the key a
// signing oracle for every domain).
export const SIGNER_DOMAINS = [POLICY_DOMAIN, REGISTRATION_DOMAIN, REVOCATION_DOMAIN, ALIASES_DOMAIN, DOCUMENT_DOMAIN_V2, NOTICE_RECIPIENTS_DOMAIN, REQUESTS_LIST_DOMAIN, POLICY_READ_DOMAIN, POLICY_OP_DOMAIN] as const;

export type SignerDomain = (typeof SIGNER_DOMAINS)[number];

export function isSignerDomain(value: unknown): value is SignerDomain {
  return typeof value === 'string' && (SIGNER_DOMAINS as readonly string[]).includes(value);
}

/** The two operations of E4 that derive pair secrets inside the extension (they are messages of their own, not `sign` domains: nothing raw is ever signed for them). */
export const OPERATION_KINDS = ['approve-candidacy', 'distribute'] as const;
export type OperationKind = (typeof OPERATION_KINDS)[number];

/** What a summary is about: a signed document domain, or an E4 operation. */
export type SummaryDomain = SignerDomain | OperationKind;

/**
 * The domains whose dated fields (`issuedAt`, `notBefore`) the extension checks against its own clock before showing anything (`clock-ahead` / `clock-behind`, MACH-240).
 * `registration` is not in it (it carries `validFrom`/`validTo`, judged by the target). The extension has the same list (its test proves it).
 */
export const CLOCK_BOUND_DOMAINS: readonly SignerDomain[] = [POLICY_DOMAIN, POLICY_OP_DOMAIN, REVOCATION_DOMAIN, ALIASES_DOMAIN, NOTICE_RECIPIENTS_DOMAIN, DOCUMENT_DOMAIN_V2, REQUESTS_LIST_DOMAIN, POLICY_READ_DOMAIN];

/**
 * The domains of the builds that predate the `domains` field of `status` (the seven an old build lists in its own refusal). A status with no `domains` is read as
 * exactly these, never as "everything": a newer domain (policy-read, policy-op) is then missing, and the page says so before a click.
 */
export const DOMAINS_BEFORE_THE_LIST: readonly string[] = SIGNER_DOMAINS.slice(0, 7);
