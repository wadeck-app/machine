import { CLOCK_BOUND_DOMAINS, DOMAINS_BEFORE_THE_LIST, SIGNER_DOMAINS, SIGNER_PROTOCOL_VERSION_MANY, type StatusReply } from '@wadeck-app/machine-webcrypto';

// Does the paired extension sign every document the page can ask for? Answered from `status` BEFORE any click (ONE place: every flow reads it through `extensionReadyIn`,
// the Sign rows and the status line). Pure. A build that does not send its domain list is read as the seven domains of the builds before the field, never as complete.

export type Coverage =
  | { kind: 'ok' }
  | {
      kind: 'outdated';
      /** The build the extension reports (undefined: it reports none). */
      actual: string | undefined;
      /** The build the page expects (undefined: the machine module could not say). */
      needed: string | undefined;
      /** The domains the page needs and this build does not sign; empty when only sign-many (protocol 2) is missing. */
      missing: string[];
      /** One sentence: what this build cannot do, in plain words. */
      detail: string;
    };

const WORDS: Record<string, string> = {
  'machine/policy/v1': 'allowing or blocking commands on a machine',
  'machine/registration/v1': 'registering a machine',
  'machine/revocation/v1': 'revoking a machine',
  'machine/aliases/v1': 'command aliases',
  'machine/document/v2': 'sending signed documents to a machine',
  'machine/notice-recipients/v1': 'notice recipients',
  'machine/requests-list/v1': 'listing the requests of a machine',
  'machine/policy-read/v1': 'reading the policy of a machine',
  'machine/policy-op/v1': 'changing the policy of a machine',
};

/** What a domain is, without the internal name (an unknown domain keeps its name: it is the only thing to say). */
export function domainWords(domain: string): string {
  return WORDS[domain] ?? `documents of type ${domain}`;
}

/**
 * `needs`: the domains the action signs (default: all the page knows). `refused`: domains an extension answered `unknown-domain` for in this page, missing whatever `status` said.
 * `needed`: the build the machine module expects, for the sentence only.
 */
export function checkExtensionCoverage(status: StatusReply | undefined, needed: string | undefined, needs: readonly string[] = SIGNER_DOMAINS, refused: readonly string[] = []): Coverage {
  const known = status?.domains ?? DOMAINS_BEFORE_THE_LIST;
  const missing = needs.filter((d) => !known.includes(d) || refused.includes(d));
  const noMany = status !== undefined && !(status.protocols ?? []).includes(SIGNER_PROTOCOL_VERSION_MANY);
  // Only the extension saying `true` counts: an older build does not send the field, and what it does not say it does not do. Only for an action that signs a dated body.
  const noClock = status !== undefined && status.clockBound !== true && needs.some((d) => (CLOCK_BOUND_DOMAINS as readonly string[]).includes(d));
  if (missing.length === 0 && !noMany && !noClock) {
    return { kind: 'ok' };
  }
  const parts: string[] = [];
  if (missing.length > 0) {
    parts.push(`it cannot sign: ${missing.map(domainWords).join(', ')}`);
  }
  if (noMany) {
    parts.push('it cannot sign several documents with one confirmation');
  }
  if (noClock) {
    parts.push('it cannot protect you from a wrong date, so this page will not sign anything dated with it (the machine command line still works)');
  }
  return { kind: 'outdated', actual: status?.extVersion, needed, missing, detail: `This build is older than the page: ${parts.join('; ')}.` };
}
