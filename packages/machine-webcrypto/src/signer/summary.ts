import type { RegistrationBody, RevocationBody } from '@wadeck-app/machine-core';
import { ALIASES_DOMAIN, type AliasesBody } from '../aliases.js';
import { DOCUMENT_DOMAIN_V2, POLICY_DOMAIN, REGISTRATION_DOMAIN, REVOCATION_DOMAIN } from '../documents.js';
import { NOTICE_RECIPIENTS_DOMAIN, type NoticeRecipientsBody } from '../noticeRecipients.js';
import { POLICY_OP_DOMAIN, type PolicyOpBody } from '../policyOp.js';
import { POLICY_READ_DOMAIN, type PolicyReadBody } from '../policyRead.js';
import { REQUESTS_LIST_DOMAIN, type RequestsListBody } from '../requestsList.js';
import { hasNoExpiry } from '../validity.js';
import { BodyProblem, assertBodyForDomain } from './bodies.js';
import { isSignerDomain, type SignerDomain } from './domains.js';
import { summarizePolicy } from './summaryPolicy.js';
import { SummaryBuilder, esc, iso, plural, type Summary, type SummaryOptions } from './summaryTypes.js';

export type { LineKind, PolicyBaselineInfo, Summary, SummaryLine, SummaryOptions, SummaryPlaceholder, SummarySegment } from './summaryTypes.js';

// The human summary of one signature, built from the CANONICAL BODY only: the function takes the domain and the validated body, nothing else from the
// page (the label of a `sign` message is returned apart by prepareSign and never reaches this file). Every field of the body appears in the text,
// so two different bodies never render the same summary (summary tests change every leaf in turn).

/** What a document kind does once opened, and whether it widens rights: the kind is the only clear part of a sealed document. */
const DOCUMENT_KINDS_INFO: Record<string, { widens: boolean; note: string }> = {
  policy: { widens: true, note: 'This kind installs an allow list on the addressee' },
  peer: { widens: true, note: 'This kind introduces a machine registration and its pair secret to the addressee' },
  'self-registration': { widens: true, note: 'This kind gives the addressee its own registration' },
  revocation: { widens: false, note: 'This kind removes trust' },
  aliases: { widens: false, note: 'This kind carries names, not rights' },
  'notice-recipients': { widens: false, note: 'This kind carries information, not a right' },
};

function summarizeRegistration(body: RegistrationBody): Summary {
  const out = new SummaryBuilder();
  out.add('title', 0, `Register machine ${esc(body.name)}: the network will trust this machine`, true);
  out.add('field', 0, `Machine uuid ${body.uuid}`);
  out.add('field', 0, `Identity public key ${body.identityPublicKey}`);
  out.add('field', 0, `Registration serial ${body.serial}`);
  if (hasNoExpiry(body.validTo, body.validFrom)) {
    out.add('field', 0, `Valid from ${iso(body.validFrom)}, no expiry (until ${iso(body.validTo)})`);
  } else {
    const span = body.validTo - body.validFrom;
    out.add('field', 0, `Valid from ${iso(body.validFrom)} until ${iso(body.validTo)} (${span % 86_400 === 0 ? plural(span / 86_400, 'day') : plural(span, 'second')})`);
  }
  out.add('field', 0, `Signed by admin key ${body.adminKeyId}`);
  out.widenCount = 1;
  return out.build(REGISTRATION_DOMAIN, true);
}

function summarizeRevocation(body: RevocationBody): Summary {
  const out = new SummaryBuilder();
  out.add('title', 0, `Revoke ${plural(body.entries.length, 'machine')} (list issued ${iso(body.issuedAt)})`);
  out.add('field', 0, `Signed by admin key ${body.adminKeyId}`);
  for (const e of body.entries) out.add('entry', 1, `machine ${e.uuid}, serial ${e.serial}`);
  out.add('note', 0, 'Revoking removes trust: it grants nothing');
  return out.build(REVOCATION_DOMAIN, false);
}

function summarizeAliases(body: AliasesBody): Summary {
  const out = new SummaryBuilder();
  out.add('title', 0, `Set the network aliases: list serial ${body.serial}, issued ${iso(body.issuedAt)}, ${plural(body.entries.length, 'alias', 'aliases')}`);
  out.add('field', 0, `Signed by admin key ${body.adminKeyId}`);
  for (const e of body.entries) out.add('entry', 1, `alias ${esc(e.alias)} -> machine ${e.uuid}`);
  out.add('note', 0, 'An alias is a name, not a right');
  return out.build(ALIASES_DOMAIN, false);
}

function summarizeNoticeRecipients(body: NoticeRecipientsBody): Summary {
  const out = new SummaryBuilder();
  out.add('title', 0, `Set who receives request notices: list serial ${body.serial}, issued ${iso(body.issuedAt)}, ${plural(body.recipients.length, 'machine')}`);
  out.add('field', 0, `Signed by admin key ${body.adminKeyId}`);
  for (const uuid of body.recipients) out.add('entry', 1, `machine ${uuid}`);
  out.add('note', 0, 'Notices are information, not a right');
  return out.build(NOTICE_RECIPIENTS_DOMAIN, false);
}

function summarizeRequestsList(body: RequestsListBody): Summary {
  const out = new SummaryBuilder();
  out.add('title', 0, `Ask machine ${body.target} for its held and refused requests (read-only)`);
  out.add('field', 0, `Asked from machine ${body.source}, at most ${plural(body.limit, 'group')}`);
  out.add('field', 0, `Valid for ${plural(body.expiresAt - body.issuedAt, 'second')}: from ${iso(body.issuedAt)} until ${iso(body.expiresAt)}`);
  out.add('field', 0, `Request id ${body.id}, nonce ${body.nonce}`);
  return out.build(REQUESTS_LIST_DOMAIN, false);
}

function summarizePolicyRead(body: PolicyReadBody): Summary {
  const out = new SummaryBuilder();
  out.add('title', 0, `Read the policy that machine ${body.target} enforces now (read-only, nothing is changed)`);
  out.add('field', 0, `Asked from machine ${body.source}`);
  out.add('field', 0, `Valid for ${plural(body.expiresAt - body.issuedAt, 'second')}: from ${iso(body.issuedAt)} until ${iso(body.expiresAt)}`);
  out.add('field', 0, `Request id ${body.id}, nonce ${body.nonce}`);
  return out.build(POLICY_READ_DOMAIN, false);
}

function summarizePolicyOp(body: PolicyOpBody): Summary {
  const out = new SummaryBuilder();
  const removed = body.items.filter(i => i.action === 'remove').length;
  const blocked = body.items.length - removed;
  const parts = [...(removed > 0 ? [`remove ${plural(removed, 'allowed command')}`] : []), ...(blocked > 0 ? [`block ${plural(blocked, 'command')}`] : [])];
  out.add('title', 0, `Restrict machine ${body.target}: ${parts.join(' and ')} (nothing is granted)`);
  out.add('field', 0, `Signed by admin key ${body.adminKeyId}, on machine ${body.signer}`);
  out.add('field', 0, `Issued ${iso(body.issuedAt)}; the machine takes it from ${iso(body.notBefore)} until ${iso(body.notAfter)} (after that it refuses it: sign again)`);
  out.add('field', 0, `Restriction id ${body.id}, op level ${body.level}`);
  for (const item of body.items) {
    const command = `${item.shell} ${esc(item.text)}${item.text === item.expanded ? '' : ` (the alias stands for ${esc(item.expanded)})`}`;
    if (item.action === 'put') {
      out.add('entry', 1, `Block (refused before any allow): ${command}`);
    } else if (item.list === 'defaults') {
      out.add('entry', 1, `Remove from the list for every peer${item.scope === 'list' ? ' only' : ', and from the own lists that allow the same command'}: ${command}`);
    } else {
      out.add('entry', 1, `Remove from the own list of peer ${item.list.slice('peers.'.length)}: ${command}`);
    }
  }
  out.add('note', 0, 'A restriction only removes or blocks. Lifting it needs a whole policy signed after a read of the machine');
  return out.build(POLICY_OP_DOMAIN, false);
}

interface SealedDocumentBody {
  kind: string;
  to: string;
  id: string;
  issuedAt: number;
  expiresAt: number;
}

function summarizeDocument(body: SealedDocumentBody): Summary {
  const out = new SummaryBuilder();
  const info = DOCUMENT_KINDS_INFO[body.kind];
  if (info === undefined) {
    throw new BodyProblem(`document: no summary for the kind ${esc(body.kind)}: update the extension`);
  }
  out.add('title', 0, `Send a sealed ${esc(body.kind)} document to machine ${body.to}`, info.widens);
  out.add('note', 0, info.note);
  out.add('field', 0, `Document id ${body.id}, issued ${iso(body.issuedAt)}, expires ${iso(body.expiresAt)}`);
  out.add('not-shown', 0, 'NOT SHOWN: the content is sealed to the addressee; only the kind, the addressee, the id and the dates are signed in the clear. Check them against what you asked for');
  out.blind = true;
  out.notShown.push('the sealed content of the document');
  if (info.widens) {
    out.widenCount = 1;
  }
  return out.build(DOCUMENT_DOMAIN_V2, info.widens);
}

/**
 * The summary of `body` for `domain`. Refuses (throws, naming the problem) a domain this extension does not sign and a body no machine would accept, so
 * a renderer used alone can never show a document the signer would not sign.
 */
export function summarize(domain: SignerDomain, body: unknown, options: SummaryOptions): Summary {
  if (!isSignerDomain(domain)) {
    throw new Error(`summarize: the domain ${esc(String(domain))} is not one the signer signs`);
  }
  try {
    assertBodyForDomain(domain, body);
  } catch (e) {
    throw new Error((e as Error).message);
  }
  switch (domain) {
    case POLICY_DOMAIN:
      return summarizePolicy(body as never, options);
    case REGISTRATION_DOMAIN:
      return summarizeRegistration(body as RegistrationBody);
    case REVOCATION_DOMAIN:
      return summarizeRevocation(body as RevocationBody);
    case ALIASES_DOMAIN:
      return summarizeAliases(body as AliasesBody);
    case NOTICE_RECIPIENTS_DOMAIN:
      return summarizeNoticeRecipients(body as NoticeRecipientsBody);
    case REQUESTS_LIST_DOMAIN:
      return summarizeRequestsList(body as RequestsListBody);
    case POLICY_OP_DOMAIN:
      return summarizePolicyOp(body as PolicyOpBody);
    case POLICY_READ_DOMAIN:
      return summarizePolicyRead(body as PolicyReadBody);
    case DOCUMENT_DOMAIN_V2:
      return summarizeDocument(body as SealedDocumentBody);
  }
}
