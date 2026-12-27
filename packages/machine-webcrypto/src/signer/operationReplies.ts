import type { SignedDocument, SignedRegistration } from '@wadeck-app/machine-core';
import type { BuiltApproval } from '../approvalBuilder.js';
import { canonicalize, type Json } from '../canonical.js';
import type { BuiltDistribution, DistributionBuildFailure } from '../distributionBuilder.js';
import { DOCUMENT_DOMAIN_V2, REGISTRATION_DOMAIN } from '../documents.js';
import { NOTICE_RECIPIENTS_DOMAIN } from '../noticeRecipients.js';
import { verifyBody } from '../signed.js';
import { hasNoExpiry } from '../validity.js';
import type { ApprovalRequest, DistributionRequest } from '../operationSigner.js';

// What the page believes of an answer of the extension to `approve-candidacy` or `distribute`. The extension is trusted to sign, not to be right: every signature
// returned is verified with the admin key this machine pinned, and every document must be one of the kinds the request allows, addressed to a machine of the request.
// A reply that does not fit is a thrown `OperationReplyError`: nothing is posted.

export class OperationReplyError extends Error {
  constructor(message: string) {
    super(`${message}. Nothing is posted. Update the Machine signer extension and the machine module; if it keeps happening, treat it as a fault`);
    this.name = 'OperationReplyError';
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const signedShape = (v: unknown): v is { body: Record<string, unknown>; signature: string } => isObject(v) && isObject(v['body']) && typeof v['signature'] === 'string';
const asSigned = (v: unknown): { body: Json; signature: string } => v as { body: Json; signature: string };

async function registrationOf(value: unknown, what: string, expected: { uuid: string; name: string; identityPublicKey: string }, adminKeyId: string, adminPublicKey: string, now: unknown): Promise<SignedRegistration> {
  if (!signedShape(value)) {
    throw new OperationReplyError(`the reply holds no signed registration for ${what}`);
  }
  if (!(await verifyBody(REGISTRATION_DOMAIN, asSigned(value), adminPublicKey))) {
    throw new OperationReplyError(`the registration of ${what} does not verify with the admin key pinned on this machine (${adminKeyId})`);
  }
  const b = value.body;
  if (b['uuid'] !== expected.uuid || b['name'] !== expected.name || b['identityPublicKey'] !== expected.identityPublicKey || b['adminKeyId'] !== adminKeyId) {
    throw new OperationReplyError(`the registration of ${what} is not the one that was proposed (another machine, name, key or admin key)`);
  }
  if (typeof b['serial'] !== 'number' || b['serial'] !== b['validFrom'] || b['serial'] !== now || typeof b['validTo'] !== 'number' || !hasNoExpiry(b['validTo'], b['validFrom'] as number)) {
    throw new OperationReplyError(`the registration of ${what} does not have the serial, start and validity of an approval (no expiry)`);
  }
  return value as unknown as SignedRegistration;
}

/** The answer to `approve-candidacy`, checked against what was proposed. */
export async function readApprovalReply(reply: unknown, request: Pick<ApprovalRequest, 'candidate' | 'adminMachine' | 'adminKeyId' | 'adminPublicKey'>): Promise<BuiltApproval> {
  if (!isObject(reply) || reply['ok'] !== true || reply['operation'] !== 'approve-candidacy') {
    throw new OperationReplyError('the extension answered something other than an approval');
  }
  const { candidate, adminMachine } = request;
  const now = reply['now'];
  if (typeof now !== 'number' || !Number.isSafeInteger(now)) {
    throw new OperationReplyError('the approval carries no time');
  }
  if (typeof reply['finalCode'] !== 'string') {
    throw new OperationReplyError('the approval carries no security code');
  }
  const regs = reply['registrations'];
  if (!isObject(regs)) {
    throw new OperationReplyError('the approval carries no registrations');
  }
  const registrations: BuiltApproval['registrations'] = { candidate: await registrationOf(regs['candidate'], `the candidate ${candidate.name}`, candidate, request.adminKeyId, request.adminPublicKey, now) };
  const pair = adminMachine !== null && adminMachine.uuid !== candidate.uuid;
  if (pair) {
    registrations.adminMachine = await registrationOf(regs['adminMachine'], `the admin machine ${adminMachine.name}`, adminMachine, request.adminKeyId, request.adminPublicKey, now);
  } else if (regs['adminMachine'] !== undefined) {
    throw new OperationReplyError('the approval re-issues the registration of an admin machine although none is paired with the candidate');
  }
  const approval = reply['approval'];
  if (!isObject(approval) || approval['v'] !== 2 || approval['random'] !== candidate.random || typeof approval['sealed'] !== 'string' || approval['sealed'] === '') {
    throw new OperationReplyError('the approval to send to the relay is malformed or is for another candidacy');
  }
  const imported = reply['adminImport'];
  if (pair) {
    if (!isObject(imported) || imported['adminUuid'] !== adminMachine.uuid || imported['candidateUuid'] !== candidate.uuid || imported['random'] !== candidate.random || typeof imported['sealedPairSecret'] !== 'string' || imported['sealedPairSecret'] === '') {
      throw new OperationReplyError('the import for the admin machine is malformed or is for another machine');
    }
    if (canonicalize(imported['registration'] as Json) !== canonicalize(registrations.candidate as unknown as Json)) {
      throw new OperationReplyError('the import for the admin machine holds another registration than the candidate one');
    }
  } else if (imported !== null) {
    throw new OperationReplyError('the approval imports a pair secret although there is no pair');
  }
  return { approval: approval as unknown as BuiltApproval['approval'], adminImport: imported as BuiltApproval['adminImport'], finalCode: reply['finalCode'], registrations };
}

const DISTRIBUTION_KINDS = ['peer', 'notice-recipients', 'aliases', 'self-registration'];

/** The answer to `distribute`, checked against what was proposed. */
export async function readDistributionReply(reply: unknown, request: Pick<DistributionRequest, 'subject' | 'others' | 'noticeRecipients' | 'aliases' | 'selfRegistration' | 'adminPublicKey'>): Promise<BuiltDistribution> {
  if (!isObject(reply) || reply['ok'] !== true || reply['operation'] !== 'distribute') {
    throw new OperationReplyError('the extension answered something other than a distribution');
  }
  if (!Array.isArray(reply['documents']) || !Array.isArray(reply['failures'])) {
    throw new OperationReplyError('the distribution carries no list of documents or of failures');
  }
  const subjectUuid = request.subject.body.uuid;
  const known = new Set([subjectUuid, ...request.others.map((o) => o.body.uuid)]);
  const ids = new Set<string>();
  for (const [i, d] of reply['documents'].entries()) {
    if (!signedShape(d)) {
      throw new OperationReplyError(`document ${i} of the distribution is malformed`);
    }
    const body = d.body;
    if (!(await verifyBody(DOCUMENT_DOMAIN_V2, asSigned(d), request.adminPublicKey))) {
      throw new OperationReplyError(`document ${i} of the distribution does not verify with the admin key pinned on this machine`);
    }
    const kind = body['kind'];
    const to = body['to'];
    if (typeof kind !== 'string' || !DISTRIBUTION_KINDS.includes(kind)) {
      throw new OperationReplyError(`document ${i} of the distribution has a kind this page did not ask for`);
    }
    if (typeof to !== 'string' || !known.has(to)) {
      throw new OperationReplyError(`document ${i} of the distribution is addressed to a machine that is not part of the request`);
    }
    if (kind === 'aliases' && (to !== subjectUuid || request.aliases === null)) {
      throw new OperationReplyError(`document ${i} of the distribution sends aliases that were not asked for`);
    }
    if (kind === 'self-registration' && (to !== subjectUuid || !request.selfRegistration)) {
      throw new OperationReplyError(`document ${i} of the distribution sends a registration to a machine that was not to receive its own`);
    }
    const id = body['id'];
    if (typeof id !== 'string' || ids.has(id)) {
      throw new OperationReplyError(`document ${i} of the distribution has no id, or repeats one`);
    }
    ids.add(id);
  }
  const list = reply['noticeRecipients'];
  if (list !== null && list !== undefined) {
    if (request.noticeRecipients !== null) {
      throw new OperationReplyError('the distribution signs a new list of notice recipients although one is stored');
    }
    if (!signedShape(list) || !(await verifyBody(NOTICE_RECIPIENTS_DOMAIN, asSigned(list), request.adminPublicKey))) {
      throw new OperationReplyError('the new list of notice recipients does not verify with the admin key pinned on this machine');
    }
  }
  const failures: DistributionBuildFailure[] = [];
  for (const f of reply['failures']) {
    if (!isObject(f) || typeof f['toUuid'] !== 'string' || typeof f['toName'] !== 'string' || typeof f['message'] !== 'string' || typeof f['kind'] !== 'string' || !DISTRIBUTION_KINDS.includes(f['kind'])) {
      throw new OperationReplyError('a failure of the distribution is malformed');
    }
    failures.push({ toUuid: f['toUuid'], toName: f['toName'].slice(0, 80), kind: f['kind'] as DistributionBuildFailure['kind'], message: f['message'].slice(0, 500) });
  }
  return { documents: reply['documents'] as unknown as SignedDocument[], noticeRecipients: (list ?? null) as BuiltDistribution['noticeRecipients'], failures };
}
