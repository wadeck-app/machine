import type { Json } from '../canonical.js';
import { canonicalize, signingInput } from '../canonical.js';
import { hex, sha256 } from '../keys.js';
import { decide, type SignDecision } from './decide.js';
import type { SignerDomain } from './domains.js';
import { parsePageMessage, type MessageRefusal, type SignPageMessage } from './messages.js';
import { summarize, type Summary, type SummaryOptions } from './summary.js';

export interface PreparedSign {
  domain: SignerDomain;
  /** The canonical JSON the summary was built from and that is signed. */
  canonical: string;
  /** The exact bytes to sign (domain, NUL, canonical body): hand them to the key, nothing else. */
  signingInput: Uint8Array;
  /** SHA-256 of `signingInput`, hex: the Sign click must carry it, so a second request cannot be signed under the summary of the first (review H3). */
  digest: string;
  summary: Summary;
  /** The text the page asked to show, to display apart as "from the page, untrusted". It is not part of the summary and not signed. */
  pageLabel: string | null;
  decision: SignDecision;
}

/**
 * One `sign` message in, everything the extension window needs out. The message is parsed again here (a caller that skipped the parser cannot get a
 * summary of an unvalidated body). The summary, the bytes and the digest all come from the same parsed body.
 */
export async function prepareSign(message: SignPageMessage, options: Pick<SummaryOptions, 'now' | 'baseline' | 'noBaselineReason'>): Promise<{ ok: true; prepared: PreparedSign } | MessageRefusal> {
  const parsed = parsePageMessage(message);
  if (!parsed.ok) {
    return parsed;
  }
  if (parsed.message.type !== 'sign') {
    return { ok: false, code: 'unknown-type', field: 'type', message: `prepareSign needs a "sign" message (got "${parsed.message.type}")` };
  }
  const { domain, body, label } = parsed.message;
  const summary = summarize(domain, body, { now: options.now, ...(options.baseline === undefined ? {} : { baseline: options.baseline }), ...(options.noBaselineReason === undefined ? {} : { noBaselineReason: options.noBaselineReason }) });
  const bytes = signingInput(domain, body as Json);
  return {
    ok: true,
    prepared: { domain, canonical: canonicalize(body as Json), signingInput: bytes, digest: hex(await sha256(bytes)), summary, pageLabel: label ?? null, decision: decide(summary) },
  };
}
