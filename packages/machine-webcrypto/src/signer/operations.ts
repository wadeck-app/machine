import type { SignedDocument, SignedRegistration } from '@wadeck-app/machine-core';
import type { SignedAliases } from '../aliases.js';
import { buildApproval, type BuiltApproval } from '../approvalBuilder.js';
import { canonicalize, signingInput, type Json } from '../canonical.js';
import { buildDistribution, type DistributionBuildFailure } from '../distributionBuilder.js';
import { REGISTRATION_DOMAIN } from '../documents.js';
import { hex, sha256 } from '../keys.js';
import { ALIASES_DOMAIN } from '../aliases.js';
import { NOTICE_RECIPIENTS_DOMAIN, type SignedNoticeRecipients } from '../noticeRecipients.js';
import { finalCode as computeFinalCode } from '../sas.js';
import { verifyBody } from '../signed.js';
import { decide, type SignDecision } from './decide.js';
import type { OperationKind } from './domains.js';
import { parsePageMessage, type ApproveCandidacyPageMessage, type DistributePageMessage, type MessageRefusal } from './messages.js';
import { SummaryBuilder, esc, iso, plural, type Summary } from './summaryTypes.js';

// E4 (spec browser-signer-extension.md 17.2 and 17.4): `approve-candidacy` and `distribute` run INSIDE the extension. The page sends the INPUTS of `buildApproval` and
// `buildDistribution`; this file builds the summary from them (what will be approved, who will be told about whom), and after the click builds the documents with the
// unlocked key. The pair secrets are derived here and leave only sealed in documents: there is no "derive and return" message, so the key is not a signing oracle for
// them (H5). The summary and the bytes of the digest come from the same parsed message; the label of the page never enters them.

export interface PreparedOperation {
  /** Which operation it is (the same word as the `domain` of a prepared signature: the popup treats both alike). */
  domain: OperationKind;
  message: ApproveCandidacyPageMessage | DistributePageMessage;
  /** The canonical JSON of what will be built from (the message without its label, and the time): what the digest covers. */
  canonical: string;
  /** SHA-256 of the canonical inputs, hex: the Sign click must carry it, so a second request cannot be signed under the summary of the first (review H3). */
  digest: string;
  summary: Summary;
  pageLabel: string | null;
  decision: SignDecision;
  /** Epoch seconds, from the extension's clock when the request was prepared: the serial and the start of every registration, the date of the lists. The page does not choose it. */
  now: number;
  /** `approve-candidacy` only: the security code the human compares with the candidate's screen, computed here from the keys on the summary. */
  finalCode?: string;
}

export interface OperationOptions {
  now: number;
  /** The admin public key the extension is paired with (every signed input must verify with it). */
  adminPublicKey: string;
  adminKeyId: string;
}

export interface ApproveCandidacyReply {
  v: 1;
  ok: true;
  operation: 'approve-candidacy';
  now: number;
  approval: BuiltApproval['approval'];
  adminImport: BuiltApproval['adminImport'];
  finalCode: string;
  registrations: BuiltApproval['registrations'];
}
export interface DistributeReply {
  v: 1;
  ok: true;
  operation: 'distribute';
  now: number;
  documents: SignedDocument[];
  noticeRecipients: SignedNoticeRecipients | null;
  failures: DistributionBuildFailure[];
}
export type OperationReply = ApproveCandidacyReply | DistributeReply;

const refuse = (code: MessageRefusal['code'], field: string, message: string): MessageRefusal => ({ ok: false, code, field, message });

const asJson = (value: unknown): Json => value as Json;

// ---- summaries

function summarizeApproval(m: ApproveCandidacyPageMessage, now: number, code: string): Summary {
  const out = new SummaryBuilder();
  const c = m.candidate;
  const a = m.adminMachine;
  out.add('title', 0, `Approve machine ${esc(c.name)}: the network will trust it`, true);
  out.add('field', 0, `Candidate uuid ${c.uuid}`);
  out.add('field', 0, `Candidate identity public key ${c.identityPublicKey}`);
  out.add('field', 0, `Candidacy random ${c.random}`);
  out.add('field', 0, `Security code ${code}: compare it with the code shown by ${esc(c.name)} and sign only if they are the same (computed here from the candidate key, the admin key ${m.adminKeyId} and the random)`);
  out.add('field', 0, `Registration serial ${now}, valid from ${iso(now)}, no expiry`);
  out.add('field', 0, `Signed by admin key ${m.adminKeyId}`);
  if (a === null) {
    out.add('note', 0, 'There is no admin machine identity: the candidate is registered and no pair secret is derived');
  } else {
    out.add('field', 0, `Admin machine ${esc(a.name)}, uuid ${a.uuid}`);
    out.add('field', 0, `Admin machine identity public key ${a.identityPublicKey}`);
    if (a.uuid === c.uuid) {
      out.add('note', 0, 'The candidate is the admin machine itself: it is registered and no pair secret is derived');
    } else {
      out.add('entry', 1, `The registration of ${esc(a.name)} is re-issued with serial ${now}, valid from ${iso(now)}, no expiry`, true);
      out.add('note', 0, `A pair secret between ${esc(c.name)} and ${esc(a.name)} is derived in this extension and sealed to both machines: it is never displayed and never leaves this extension in clear`);
      out.widenCount += 1;
    }
  }
  out.widenCount += 1;
  return out.build('approve-candidacy', true);
}

function summarizeDistribution(m: DistributePageMessage, now: number): Summary {
  const out = new SummaryBuilder();
  const s = m.subject.body;
  const others = m.others;
  out.add('title', 0, `Introduce machine ${esc(s.name)} to ${plural(others.length, 'other machine')} and them to it`, true);
  out.add('field', 0, `Machine uuid ${s.uuid}, registration serial ${s.serial}`);
  out.add('field', 0, `Identity public key ${s.identityPublicKey}`);
  out.add('field', 0, `Registration valid from ${iso(s.validFrom)} until ${iso(s.validTo)}`);
  out.add('field', 0, `Admin machine uuid ${m.adminUuid}, signed by admin key ${m.adminKeyId}`);
  out.add('field', 0, `Documents are built at ${iso(now)}`);
  let documents = 0;
  if (others.length === 0) {
    out.add('note', 0, 'There is no other machine to tell about it');
  } else {
    out.add('section', 0, 'Other machines told');
    for (const o of others) {
      out.add('entry', 1, `${esc(o.body.name)}, uuid ${o.body.uuid}, serial ${o.body.serial}, identity public key ${o.body.identityPublicKey}: receives a peer document about ${esc(s.name)}, sends one back to ${esc(s.name)}`, true);
    }
    out.add('note', 0, `${others.length === 1 ? 'The pair secret is' : `The ${others.length} pair secrets are`} between ${esc(s.name)} and each of these machines derived in this extension and sealed to the two machines: never displayed, never left in clear`);
    documents += 2 * others.length;
    out.widenCount += others.length;
  }
  out.widenCount += 1;
  const list = m.noticeRecipients;
  if (list === null) {
    out.add('field', 0, `No list of notice recipients is stored: a new list of the admin machine ${m.adminUuid} alone is signed here (serial ${now}) and sent to ${plural(others.length + 1, 'machine')}`);
  } else {
    out.add('field', 0, `List of notice recipients, serial ${list.body.serial}, issued ${iso(list.body.issuedAt)}, ${plural(list.body.recipients.length, 'machine')}: sent as it is to ${plural(others.length + 1, 'machine')}`);
    for (const uuid of list.body.recipients) out.add('entry', 1, `machine ${uuid}`);
  }
  documents += others.length + 1;
  const aliases = m.aliases;
  if (aliases === null) {
    out.add('field', 0, 'No network aliases are stored: none is sent');
  } else {
    out.add('field', 0, `Network aliases, serial ${aliases.body.serial}, issued ${iso(aliases.body.issuedAt)}, ${plural(aliases.body.entries.length, 'alias', 'aliases')}: sent as they are to ${esc(s.name)} only`);
    for (const e of aliases.body.entries) out.add('entry', 1, `alias ${esc(e.alias)} -> machine ${e.uuid}`);
    documents += 1;
  }
  if (m.selfRegistration) {
    out.add('field', 0, `Also sends ${esc(s.name)} its own registration, so that it takes the name ${esc(s.name)}`, true);
    documents += 1;
    out.widenCount += 1;
  }
  out.add('field', 0, `${plural(documents, 'sealed document')} will be built`);
  return out.build('distribute', true);
}

// ---- prepare

const OPERATION_DOMAIN: Record<OperationKind, string> = {
  'approve-candidacy': 'machine/signer-operation/approve-candidacy/v1',
  distribute: 'machine/signer-operation/distribute/v1',
};

async function verifyInputs(m: DistributePageMessage, publicKey: string): Promise<MessageRefusal | undefined> {
  const unsigned = (field: string, what: string): MessageRefusal =>
    refuse('bad-signature', field, `${field}: ${what} is not signed by the admin key this extension is paired with (the pinned admin key): the page was given altered data, or this is another network. Nothing was signed; reload the page and check \`machine admin show\``);
  if (!(await verifyBody(REGISTRATION_DOMAIN, m.subject as unknown as { body: Json; signature: string }, publicKey))) {
    return unsigned('subject', `the registration of ${esc(m.subject.body.name)}`);
  }
  for (let i = 0; i < m.others.length; i++) {
    const o = m.others[i] as SignedRegistration;
    if (!(await verifyBody(REGISTRATION_DOMAIN, o as unknown as { body: Json; signature: string }, publicKey))) {
      return unsigned(`others[${i}]`, `the registration of ${esc(o.body.name)}`);
    }
  }
  if (m.noticeRecipients !== null && !(await verifyBody(NOTICE_RECIPIENTS_DOMAIN, m.noticeRecipients as unknown as { body: Json; signature: string }, publicKey))) {
    return unsigned('noticeRecipients', 'the list of notice recipients');
  }
  if (m.aliases !== null && !(await verifyBody(ALIASES_DOMAIN, m.aliases as unknown as { body: Json; signature: string }, publicKey))) {
    return unsigned('aliases', 'the list of aliases');
  }
  return undefined;
}

function checkMembers(m: DistributePageMessage): MessageRefusal | undefined {
  if (m.subject.body.uuid === m.adminUuid) {
    return refuse('bad-body', 'subject', 'subject: the new machine is the admin machine itself: it has no other machine to be told about. Nothing was signed');
  }
  for (let i = 0; i < m.others.length; i++) {
    const o = m.others[i] as SignedRegistration;
    if (o.body.uuid === m.subject.body.uuid) {
      return refuse('bad-body', `others[${i}]`, `others[${i}]: the machine to tell about is listed among the other machines: reload the page and try again`);
    }
    if (o.body.uuid === m.adminUuid) {
      return refuse('bad-body', `others[${i}]`, `others[${i}]: the admin machine learns the new machine from the import, not from a document: reload the page and try again`);
    }
  }
  return undefined;
}

/**
 * One E4 message in, everything the extension window needs out. The message is parsed again here (a caller that skipped the parser cannot get a summary of unvalidated
 * input). The summary and the digest come from the same parsed message and the extension's own clock; every signed input is verified with the pinned admin key BEFORE a human is asked.
 */
export async function prepareOperation(message: ApproveCandidacyPageMessage | DistributePageMessage, options: OperationOptions): Promise<{ ok: true; prepared: PreparedOperation } | MessageRefusal> {
  const parsed = parsePageMessage(message);
  if (!parsed.ok) {
    return parsed;
  }
  const m = parsed.message;
  if (m.type !== 'approve-candidacy' && m.type !== 'distribute') {
    return refuse('unknown-type', 'type', `prepareOperation needs an "approve-candidacy" or "distribute" message (got "${m.type}")`);
  }
  if (m.adminKeyId !== options.adminKeyId) {
    return refuse('key-mismatch', 'adminKeyId', `adminKeyId ${m.adminKeyId} is not the admin key this extension is paired with (${options.adminKeyId}): use the page of the machine that owns that key`);
  }
  const { label, ...inputs } = m;
  const canonical = canonicalize(asJson({ ...inputs, now: options.now }));
  const digest = hex(await sha256(signingInput(OPERATION_DOMAIN[m.type], JSON.parse(canonical) as Json)));
  if (m.type === 'approve-candidacy') {
    const code = await computeFinalCode(m.candidate.identityPublicKey, options.adminPublicKey, m.candidate.random);
    const summary = summarizeApproval(m, options.now, code);
    return { ok: true, prepared: { domain: m.type, message: m, canonical, digest, summary, pageLabel: label ?? null, decision: decide(summary), now: options.now, finalCode: code } };
  }
  const members = checkMembers(m);
  if (members !== undefined) {
    return members;
  }
  const unsigned = await verifyInputs(m, options.adminPublicKey);
  if (unsigned !== undefined) {
    return unsigned;
  }
  const summary = summarizeDistribution(m, options.now);
  return { ok: true, prepared: { domain: m.type, message: m, canonical, digest, summary, pageLabel: label ?? null, decision: decide(summary), now: options.now } };
}

// ---- execute

/**
 * After the click: builds what was shown, with the unlocked key. Throws (with the fix) when the key is not the pinned one or a result does not match what was shown; the
 * caller answers `internal` and signs nothing more.
 */
export async function executeOperation(prepared: PreparedOperation, key: { privateKey: CryptoKey }, options: Pick<OperationOptions, 'adminPublicKey' | 'adminKeyId'>): Promise<OperationReply> {
  const m = prepared.message;
  if (m.adminKeyId !== options.adminKeyId) {
    throw new Error(`the key is not the pinned admin key: the request names ${m.adminKeyId}, this extension is paired with ${options.adminKeyId}. Nothing was signed`);
  }
  if (m.type === 'approve-candidacy') {
    const built = await buildApproval({ adminPrivateKey: key.privateKey, adminPublicKey: options.adminPublicKey, adminKeyId: options.adminKeyId, candidate: m.candidate, adminMachine: m.adminMachine, now: prepared.now });
    if (built.finalCode !== prepared.finalCode) {
      throw new Error('the security code built while signing differs from the one on the summary: nothing is returned. Ask again; if it persists, treat it as a fault of the extension');
    }
    for (const [which, registration] of Object.entries(built.registrations)) {
      if (!(await verifyBody(REGISTRATION_DOMAIN, registration as unknown as { body: Json; signature: string }, options.adminPublicKey))) {
        throw new Error(`the ${which} registration did not verify with the pinned admin key: nothing is returned`);
      }
    }
    return { v: 1, ok: true, operation: 'approve-candidacy', now: prepared.now, approval: built.approval, adminImport: built.adminImport, finalCode: built.finalCode, registrations: built.registrations };
  }
  const built = await buildDistribution({
    adminPrivateKey: key.privateKey,
    adminPublicKey: options.adminPublicKey,
    adminUuid: m.adminUuid,
    subject: m.subject,
    others: m.others,
    noticeRecipients: m.noticeRecipients,
    aliases: m.aliases as SignedAliases | null,
    now: prepared.now,
    selfRegistration: m.selfRegistration,
  });
  return { v: 1, ok: true, operation: 'distribute', now: prepared.now, documents: built.documents, noticeRecipients: built.noticeRecipients, failures: built.failures };
}
