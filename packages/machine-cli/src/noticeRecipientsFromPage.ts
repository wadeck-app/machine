import { existsSync } from 'node:fs';
import {
  canonicalSignedNoticeRecipients,
  compareNoticeRecipients,
  DOCUMENT_RETENTION_SECONDS,
  documentId,
  MAX_NOTICE_RECIPIENTS,
  NOTICE_RECIPIENTS_SUBJECT_UUID,
  verifyDocumentEnvelope,
  verifyNoticeRecipients,
  type SignedDocument,
  type SignedNoticeRecipients,
  type SignedRegistration,
} from '@wadeck-app/machine-core';
import { adminKeyFile, readAdminPin } from './admin.js';
import { missingAdminTokenMessage } from './adminApprove.js';
import { deliveryMachines, type DeliveryMachine } from './deliveryMachines.js';
import type { DirectDelivery } from './directDelivery.js';
import { deliverItem, keepForRetry, type RetainedItem } from './deliveryRetry.js';
import { adminRelayAccess, emptyReport, formatDistribution, type DeliveryContext, type DistributionFailure, type DistributionReport } from './distribute.js';
import { NotInitializedError } from './errors.js';
import { readMachine, type MachineIdentity } from './identity.js';
import { loadNetwork, trustedRegistrations } from './network.js';
import { installNoticeRecipients, readNoticeRecipients } from './noticeRecipientsStore.js';
import type { RelayClient } from './relayClient.js';
import { readRelayConfig } from './relayStore.js';

// Notice recipients from the page, daemon side (request-notices.md, admin-ui.md). The BROWSER holds the passphrase and signs (machine-webcrypto `buildNoticeRecipients`):
// the new list and one sealed `notice-recipients` document per trusted peer. This machine, the one that holds the admin key file, only verifies, installs and delivers,
// like `machine admin notify-to`. It never receives a passphrase or an unlocked key and signs nothing.
//
// Hard rule 4: the list only decides who receives information about requests (it is NOT a right). It is installed only when the PINNED admin key signed it, it is newer
// than the stored one and every recipient is this machine or a trusted peer.

export type Failure = { ok: false; reason: string; message: string };
const fail = (reason: string, message: string): Failure => ({ ok: false, reason, message });

export interface NoticeRecipientsContextOk {
  ok: true;
  /** The machine that holds the admin key: it installs the list itself and is not told. */
  adminMachine: { uuid: string; name: string };
  adminPublicKey: string;
  adminKeyId: string;
  /** The signed list stored here, or null when none was ever signed (the next serial is dated from the page clock). */
  current: SignedNoticeRecipients | null;
  /** The machines that may receive notices: this admin machine FIRST, then the trusted peers. */
  machines: Array<{ uuid: string; name: string }>;
  /** The registrations of the machines to tell (trusted peers, this admin machine excluded): the page verifies each against the key it unlocks, then seals a document to it. */
  recipients: SignedRegistration[];
  max: number;
}

const BAD_CONTEXT = 'expected an empty payload {}: reload the page and try again';

const notAdminHere = (configDir: string): Failure =>
  fail(
    'no-admin-key',
    `this machine has no admin key (${adminKeyFile(configDir)} does not exist): the notice recipients can only be changed from the machine that holds the admin key, run this page there (\`machine admin init\` creates the key). Nothing was signed`,
  );

function selfOf(configDir: string): MachineIdentity | Failure {
  try {
    return readMachine(configDir);
  } catch (e) {
    if (e instanceof NotInitializedError) return fail('not-initialized', `${e.message}. Nothing was signed`);
    throw e;
  }
}

/** The machines a notice may go to: this admin machine first, then the trusted peers (a revoked machine is not one). */
function machinesOf(configDir: string, self: MachineIdentity, now: number): Array<{ uuid: string; name: string }> {
  return [{ uuid: self.uuid, name: self.name }, ...loadNetwork(configDir, now).directory.machines().map((m) => ({ uuid: m.uuid, name: m.name }))];
}

/** Everything the page needs BEFORE it asks the passphrase. Read-only. Payload: exactly `{}`. */
export function noticeRecipientsContext(configDir: string, payload: unknown, now: number): NoticeRecipientsContextOk | Failure {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload) || Object.keys(payload).length > 0) return fail('bad-payload', BAD_CONTEXT);
  if (!existsSync(adminKeyFile(configDir))) return notAdminHere(configDir);
  const self = selfOf(configDir);
  if ('ok' in self) return self;
  const pin = readAdminPin(configDir);
  let current: SignedNoticeRecipients | undefined;
  try {
    current = readNoticeRecipients(configDir, pin.adminPublicKey);
  } catch (e) {
    return fail('notice-recipients-invalid', `${(e as Error).message}. Nothing was signed`);
  }
  return {
    ok: true,
    adminMachine: { uuid: self.uuid, name: self.name },
    adminPublicKey: pin.adminPublicKey,
    adminKeyId: pin.adminKeyId,
    current: current ?? null,
    machines: machinesOf(configDir, self, now),
    recipients: trustedRegistrations(configDir, now).filter((r) => r.body.uuid !== self.uuid),
    max: MAX_NOTICE_RECIPIENTS,
  };
}

export type NoticeRecipientsApplyAnswer =
  | {
      ok: true;
      serial: number;
      /** The machines that receive notices after the change, with their names. */
      recipients: Array<{ uuid: string; name: string }>;
      changed: true;
      /** True when a machine was not told: the list stands, `text.err` names them and the retry command. */
      failed: boolean;
      report: DistributionReport;
      /** The report in the words of the CLI (`formatDistribution`): `out` is the success text, `err` the failures and the retry command. */
      text: { out: string; err: string };
      /** One entry per machine told: state, cause code, one short reason, one next action. */
      machines: DeliveryMachine[];
      retry: string;
    }
  | Failure;

const FIELDS = ['signed', 'documents'];
const BAD_PAYLOAD = 'expected exactly {"signed": <signed list of notice recipients>, "documents": [<signed inbox document>...]}, nothing else: reload the page and try again';
// A generous bound: one document per trusted machine, each at most 64 KiB (the relay limit).
const MAX_DOCUMENTS = 256;

/** The command that signs and sends the list again from a terminal (it asks the admin passphrase). */
const retryOf = (names: string[]): string => `machine admin notify-to ${names.length === 0 ? '<machine>...' : names.join(' ')}`;

/**
 * Verifies what the page signed, installs the list on this machine, then delivers like `machine admin notify-to` (`put`: direct first, then the relay inbox).
 * Payload: exactly `{ signed, documents }`; any other field is refused. Nothing is installed or sent when a check fails. Once installed it stands: a failed delivery
 * is part of the answer with the retry command, never an undo.
 */
export async function noticeRecipientsApply(
  configDir: string,
  payload: unknown,
  now: number,
  options: { client?: RelayClient; /** Tries the peer channel before the inbox (decision 86). Absent: the inbox only. */ direct?: DirectDelivery } = {},
): Promise<NoticeRecipientsApplyAnswer> {
  const p = typeof payload === 'object' && payload !== null && !Array.isArray(payload) ? (payload as Record<string, unknown>) : undefined;
  if (p === undefined || Object.keys(p).some((k) => !FIELDS.includes(k)) || FIELDS.some((k) => p[k] === undefined)) return fail('bad-payload', BAD_PAYLOAD);
  const documents = p['documents'];
  if (typeof p['signed'] !== 'object' || p['signed'] === null || Array.isArray(p['signed'])) return fail('bad-payload', `"signed" is not a signed list of notice recipients: ${BAD_PAYLOAD}`);
  if (!Array.isArray(documents) || documents.length > MAX_DOCUMENTS) return fail('bad-payload', `"documents" must be a list of at most ${MAX_DOCUMENTS} signed documents: ${BAD_PAYLOAD}`);

  if (!existsSync(adminKeyFile(configDir))) return notAdminHere(configDir);
  const self = selfOf(configDir);
  if ('ok' in self) return self;
  const pin = readAdminPin(configDir);
  const nothing = 'Nothing was installed or delivered';
  const reload = `${nothing}. Reload the page and try again`;

  let signed: SignedNoticeRecipients;
  try {
    signed = canonicalSignedNoticeRecipients(p['signed']);
  } catch (e) {
    return fail('bad-notice-recipients', `the list of notice recipients is refused (${(e as Error).message}). ${nothing}`);
  }
  const verified = verifyNoticeRecipients(signed, { adminPublicKey: pin.adminPublicKey });
  if (!verified.ok) {
    return fail('bad-notice-recipients', `the list of notice recipients is refused (${verified.reason}): ${verified.message}. The page unlocked another key than the one pinned on this machine, or the list was altered. ${nothing}`);
  }
  let stored: SignedNoticeRecipients | undefined;
  try {
    stored = readNoticeRecipients(configDir, pin.adminPublicKey);
  } catch (e) {
    return fail('notice-recipients-invalid', `${(e as Error).message}. ${nothing}`);
  }
  if (compareNoticeRecipients(stored, signed) !== 'newer') {
    return fail(
      'stale-notice-recipients',
      `the list of notice recipients the page signed (serial ${signed.body.serial}) does not replace the one on this machine (serial ${stored?.body.serial}): it changed since the page read it. ${reload}`,
    );
  }

  // Information only, but only about machines that exist for this network: this machine and the peers it trusts.
  const machines = machinesOf(configDir, self, now);
  const names = new Map(machines.map((m) => [m.uuid, m.name]));
  const unknown = signed.body.recipients.filter((u) => !names.has(u));
  if (unknown.length > 0) {
    return fail(
      'bad-notice-recipients',
      `the list names ${unknown.length === 1 ? 'a machine' : 'machines'} this machine does not trust and that is not this machine (${unknown.join(', ')}): a recipient must be this machine or a trusted peer (a revoked or unknown machine is not one). ${reload}`,
    );
  }

  // What this list needs, derived HERE from what this machine holds (the page is not trusted for ids): one document per trusted machine, this one excluded.
  const recipients = trustedRegistrations(configDir, now).filter((r) => r.body.uuid !== self.uuid);
  const expected = new Map<string, { uuid: string; name: string }>();
  for (const r of recipients) expected.set(`${r.body.uuid}:${documentId(`v2:notice-recipients:${r.body.uuid}:${signed.body.serial}:${signed.signature}`)}`, { uuid: r.body.uuid, name: r.body.name });
  const received = new Map<string, SignedDocument>();
  for (const raw of documents) {
    const addressee = (raw as { body?: { to?: unknown } } | null)?.body?.to;
    const envelope = verifyDocumentEnvelope(raw, { adminPublicKey: pin.adminPublicKey, selfUuid: typeof addressee === 'string' ? addressee : '', now });
    if (!envelope.ok) return fail('bad-document', `a document is refused (${envelope.reason}): ${envelope.message}. ${reload}`);
    const key = `${envelope.body.to}:${envelope.body.id}`;
    if (!expected.has(key) || envelope.kind !== 'notice-recipients') {
      return fail(
        'bad-document',
        `document ${envelope.body.id} (${envelope.kind}, for machine ${envelope.body.to}) is not one this list needs: the page and this machine disagree about who is trusted here, or the document was altered. ${reload}`,
      );
    }
    if (received.has(key)) return fail('bad-document', `document ${envelope.body.id} was sent twice. ${reload}`);
    if (envelope.body.expiresAt - envelope.body.issuedAt > DOCUMENT_RETENTION_SECONDS) return fail('bad-document', `document ${envelope.body.id} lives longer than the relay keeps it. ${nothing}`);
    received.set(key, raw as SignedDocument);
  }

  // Everything checks out: the list is installed HERE first, whatever happens to the delivery.
  try {
    installNoticeRecipients(configDir, signed, pin.adminPublicKey);
  } catch (e) {
    return fail('refused', `${(e as Error).message}. ${nothing}`);
  }
  const chosen = signed.body.recipients.map((uuid) => ({ uuid, name: names.get(uuid) as string }));
  const retry = retryOf(chosen.map((r) => r.name));
  const report = emptyReport();
  report.machines = recipients.length;
  const told = [...expected.values()];
  const notSent: DistributionFailure[] = [];
  const items: RetainedItem[] = [];
  for (const [key, to] of expected) {
    const document = received.get(key);
    if (document === undefined) {
      notSent.push({ toUuid: to.uuid, toName: to.name, kind: 'notice-recipients', id: undefined, message: 'the page did not send the notice recipients document for this machine (it could not be built, or it was dropped): it was not delivered' });
    } else {
      items.push({ to, kind: 'notice-recipients', document, noticeList: signed });
    }
  }
  const remaining: RetainedItem[] = [];
  const subject = { uuid: NOTICE_RECIPIENTS_SUBJECT_UUID, name: 'the notice recipients' };
  const finish = (): NoticeRecipientsApplyAnswer => {
    const text = formatDistribution(report, 'the list of notice recipients', retry);
    const machinesOut = deliveryMachines(report, told, retry);
    keepForRetry(configDir, { kind: 'notice-recipients', subject, told, retry, items: remaining, persistent: notSent, removal: undefined, machines: machinesOut });
    return { ok: true, serial: signed.body.serial, recipients: chosen, changed: true, failed: text.failed, report, text: { out: text.out, err: text.err }, machines: machinesOut, retry };
  };

  const access = adminRelayAccess(configDir, options.client);
  if (access === undefined) {
    report.aborted = true;
    report.failures.push({
      toUuid: self.uuid,
      toName: 'this machine',
      kind: 'machine',
      id: undefined,
      message: `the list of notice recipients was NOT distributed: ${missingAdminTokenMessage(configDir, readRelayConfig(configDir)?.relayUrl)}`,
    });
    // Nothing was attempted: every document is kept, and the machines are told as not stored.
    remaining.push(...items);
    for (const to of told) report.failures.push({ toUuid: to.uuid, toName: to.name, kind: 'machine', id: undefined, message: 'not told: no admin relay token' });
    return finish();
  }

  const sender: DeliveryContext = { client: access.client, adminUuid: self.uuid, now: () => now, configDir, ...(options.direct === undefined ? {} : { direct: options.direct }) };
  let go = true;
  for (const item of items) {
    if (!go) {
      remaining.push(item);
      continue;
    }
    const sent = await deliverItem(sender, report, item);
    go = sent.go;
    if (!sent.stored || sent.refused) remaining.push(item);
  }
  report.failures.push(...notSent);
  return finish();
}
