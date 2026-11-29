import { existsSync } from 'node:fs';
import {
  buildRenamedRegistration,
  buildRenamedSelfRegistration,
  canonicalSignedNoticeRecipients,
  compareNoticeRecipients,
  DOCUMENT_RETENTION_SECONDS,
  DOCUMENT_SKEW_SECONDS,
  documentId,
  isUuid,
  keyId,
  NOT_YET_VALID_LEEWAY_SECONDS,
  pairSecretDocumentContext,
  registrationReplaces,
  SELF_RENAME_VALIDITY_DAYS,
  sealTo,
  verifyDocumentEnvelope,
  verifyNoticeRecipients,
  verifyRegistration,
  type SignedDocument,
  type SignedNoticeRecipients,
  type SignedRegistration,
} from '@wadeck-app/machine-core';
import { adminKeyFile, readAdminPin } from './admin.js';
import { missingAdminTokenMessage } from './adminApprove.js';
import { retryRename } from './adminRename.js';
import { networkAliasMap } from './aliasesStore.js';
import { deliveryMachines, type DeliveryMachine } from './deliveryMachines.js';
import type { DirectDelivery } from './directDelivery.js';
import { deliverItem, keepForRetry, type RetainedItem } from './deliveryRetry.js';
import { adminRelayAccess, emptyReport, formatDistribution, noteUntoldPeers, type DeliveryContext, type DistributionFailure, type DistributionReport } from './distribute.js';
import { NotInitializedError } from './errors.js';
import { readMachine, readNameSerial, setMachineName, type MachineIdentity } from './identity.js';
import { importPeer, installedRevocations, loadNetwork, registeredSerial, resolveRevokedMachine, trustedRegistrations } from './network.js';
import { installNoticeRecipients, readNoticeRecipients } from './noticeRecipientsStore.js';
import type { RelayClient } from './relayClient.js';
import { readRelayConfig } from './relayStore.js';

// Rename from the page, daemon side (admin-ui.md, "Rename from the page"). The BROWSER holds the passphrase and signs (machine-webcrypto `buildRename`): the re-issued
// registration of the machine (same uuid, same identity key, new name, serial + 1, same expiry; for THIS machine, decision 120: a new registration valid 365 days from now, which renews its trust on every peer) and the documents that carry it. This machine, the one that holds the
// admin key file, only verifies, installs and delivers, like `machine admin rename`. It never receives a passphrase or an unlocked key and signs nothing.
//
// Hard rule 4: the only thing installed is a registration signed by the PINNED admin key that is EXACTLY what `buildRenamedRegistration` plans from what this machine
// holds (re-run here), for a machine this one already trusts: a name change, no right widened, no key changed, no expiry extended (except THIS machine, whose rename renews its trust on every peer: the dialog says so).

export type Failure = { ok: false; reason: string; message: string };
const fail = (reason: string, message: string): Failure => ({ ok: false, reason, message });

export interface RenameContextOk {
  ok: true;
  /** The machine that holds the admin key: never renamed from the page, never told (it installs the registration itself). */
  adminMachine: { uuid: string; name: string };
  adminPublicKey: string;
  adminKeyId: string;
  machine: { uuid: string; name: string; serial: number; keyId: string };
  /** The registration currently trusted for the machine: the page plans the rename from its body. Null for the admin machine itself (decision 120): no registration of it is held here. */
  current: SignedRegistration | null;
  /** Only for the admin machine itself: what the page needs to plan and sign its rename. Null for every other machine. */
  self: { identityPublicKey: string; heldSerial: number; sealedPairSecrets: Record<string, string> } | null;
  /** Every machine whose name is taken: the trusted peers and this admin machine (the renamed machine included). */
  machines: Array<{ uuid: string; name: string }>;
  /** The network aliases (decision 116, alias to uuid): a name must not be an alias of another machine. */
  networkAliases: Record<string, string>;
  /** The highest serial of the machine covered by an installed revocation, or null. */
  revokedUpTo: number | null;
  /** The registrations of the other trusted machines (neither the renamed one nor the admin machine; for the admin machine itself: every trusted peer): the page verifies each against the key it unlocks, then seals documents to it. */
  others: SignedRegistration[];
  /** The list of machines that receive request notices stored here, or null when none: the page then signs `[this machine]`. */
  noticeRecipients: SignedNoticeRecipients | null;
}

const BAD_CONTEXT = 'expected exactly {"uuid": "<uuid of the machine to rename>"}: reload the page and rename again';

const notAdminHere = (configDir: string): Failure =>
  fail(
    'no-admin-key',
    `this machine has no admin key (${adminKeyFile(configDir)} does not exist): a machine can only be renamed from the machine that holds the admin key, run this page there (\`machine admin init\` creates the key). Nothing was signed`,
  );

function selfOf(configDir: string): MachineIdentity | Failure {
  try {
    return readMachine(configDir);
  } catch (e) {
    if (e instanceof NotInitializedError) return fail('not-initialized', `${e.message}. Nothing was signed`);
    throw e;
  }
}

/** Why a machine this one does not trust cannot be renamed: revoked here, or not a peer at all. */
function untrusted(configDir: string, uuid: string, nothing: string): Failure {
  const gone = resolveRevokedMachine(configDir, uuid, {});
  if (gone.ok) {
    return fail(
      'revoked',
      `"${gone.machine.name ?? gone.machine.uuid}" (${gone.machine.uuid}) is revoked here: a revoked machine cannot be renamed. Enroll it again (\`machine join\` there, then \`machine admin approve\` here) and it takes the name it joins with. ${nothing}`,
    );
  }
  return fail('not-trusted', `machine ${uuid} is not a trusted peer of this machine (see the Machines page, or \`machine status\`): only a machine this one trusts can be renamed. ${nothing}`);
}

const revokedUpToOf = (configDir: string, uuid: string): number | null =>
  installedRevocations(configDir)
    .filter((entry) => entry.uuid === uuid)
    .reduce<number | null>((best, entry) => (best === null || entry.serial > best ? entry.serial : best), null);

/** Everything the page needs BEFORE it asks the passphrase. Read-only. Payload: exactly `{ uuid }`. */
export function renameContext(configDir: string, payload: unknown, now: number): RenameContextOk | Failure {
  const p = typeof payload === 'object' && payload !== null && !Array.isArray(payload) ? (payload as Record<string, unknown>) : {};
  const uuid = p['uuid'];
  if (Object.keys(p).some((k) => k !== 'uuid') || typeof uuid !== 'string' || !isUuid(uuid)) return fail('bad-payload', BAD_CONTEXT);
  if (!existsSync(adminKeyFile(configDir))) return notAdminHere(configDir);
  const self = selfOf(configDir);
  if ('ok' in self) return self;
  if (uuid === self.uuid) return selfContext(configDir, self, now);
  const pin = readAdminPin(configDir);
  const directory = loadNetwork(configDir, now).directory;
  const peer = directory.find(uuid);
  const registrations = trustedRegistrations(configDir, now);
  const current = registrations.find((r) => r.body.uuid === uuid);
  if (peer === undefined || current === undefined) return untrusted(configDir, uuid, 'Nothing was signed');
  let noticeRecipients: SignedNoticeRecipients | null;
  try {
    noticeRecipients = readNoticeRecipients(configDir, pin.adminPublicKey) ?? null;
  } catch (e) {
    return fail('notice-recipients-invalid', `${(e as Error).message}. Nothing was signed`);
  }
  let networkAliases: Record<string, string>;
  try {
    networkAliases = networkAliasMap(configDir);
  } catch (e) {
    return fail('aliases-invalid', `${(e as Error).message}. Nothing was signed`);
  }
  return {
    ok: true,
    adminMachine: { uuid: self.uuid, name: self.name },
    adminPublicKey: pin.adminPublicKey,
    adminKeyId: pin.adminKeyId,
    machine: { uuid: current.body.uuid, name: current.body.name, serial: current.body.serial, keyId: keyId(peer.identityPublicKey) },
    current,
    self: null,
    machines: [...directory.machines().map((m) => ({ uuid: m.uuid, name: m.name })), { uuid: self.uuid, name: self.name }],
    networkAliases,
    revokedUpTo: revokedUpToOf(configDir, uuid),
    others: registrations.filter((r) => r.body.uuid !== uuid && r.body.uuid !== self.uuid),
    noticeRecipients,
  };
}

export type RenameApplyAnswer =
  | {
      ok: true;
      subject: { uuid: string; name: string };
      /** True when a machine was not told: the rename stands, `text.err` names them and the retry command. */
      failed: boolean;
      report: DistributionReport;
      /** The report in the words of the CLI (`formatDistribution`): `out` is the success text, `err` the failures and the retry command. */
      text: { out: string; err: string };
      /** One entry per machine told, the renamed one included: state, cause code, one short reason, one next action. */
      machines: DeliveryMachine[];
      retry: string;
    }
  | Failure;

/** The context of the rename of THE ADMIN MACHINE (decision 120): no registration of it is held here, every trusted peer is to be told, and the pair secret of each pair is sealed to that peer here (the page never sees it). */
function selfContext(configDir: string, self: MachineIdentity, now: number): RenameContextOk | Failure {
  const pin = readAdminPin(configDir);
  const directory = loadNetwork(configDir, now).directory;
  const registrations = trustedRegistrations(configDir, now);
  let networkAliases: Record<string, string>;
  try {
    networkAliases = networkAliasMap(configDir);
  } catch (e) {
    return fail('aliases-invalid', `${(e as Error).message}. Nothing was signed`);
  }
  const heldSerial = Math.max(readNameSerial(configDir), registeredSerial(configDir, self.uuid) ?? 0);
  const sealedPairSecrets: Record<string, string> = {};
  for (const r of registrations) {
    const peer = directory.find(r.body.uuid);
    if (peer === undefined) continue;
    sealedPairSecrets[r.body.uuid] = sealTo(r.body.identityPublicKey, peer.pairSecret, pairSecretDocumentContext(self.uuid, r.body.uuid, self.uuid));
  }
  return {
    ok: true,
    adminMachine: { uuid: self.uuid, name: self.name },
    adminPublicKey: pin.adminPublicKey,
    adminKeyId: pin.adminKeyId,
    machine: { uuid: self.uuid, name: self.name, serial: heldSerial, keyId: keyId(self.identity.publicKey) },
    current: null,
    self: { identityPublicKey: self.identity.publicKey, heldSerial, sealedPairSecrets },
    machines: [...directory.machines().map((m) => ({ uuid: m.uuid, name: m.name })), { uuid: self.uuid, name: self.name }],
    networkAliases,
    revokedUpTo: revokedUpToOf(configDir, self.uuid),
    others: registrations,
    noticeRecipients: null,
  };
}

const FIELDS = ['uuid', 'signed', 'documents', 'noticeRecipients'];
const BAD_PAYLOAD = `expected exactly {"uuid": <uuid>, "signed": <re-issued signed registration>, "documents": [<signed inbox document>...], "noticeRecipients": <signed list, or null when this machine already holds one>}, nothing else: reload the page and rename again`;
// A generous bound: two peer documents and one list per other machine, the list and the self-registration of the renamed one, each at most 16 KiB (the relay limit).
const MAX_DOCUMENTS = 256;
/** The page signs right before it posts: a registration dated long ago is a stale or replayed one (it would also dodge the expiry check of the planner). */
const MAX_BACKDATE_SECONDS = 600;

interface Expected {
  to: { uuid: string; name: string };
  kind: 'peer' | 'notice-recipients' | 'self-registration';
}

/**
 * Verifies what the page signed, installs the registration on this machine (keeping the pair secret it already shares with the machine), then delivers like
 * `machine admin rename` (`put`: direct first, then the relay inbox). Payload: exactly `{ uuid, signed, documents, noticeRecipients }`; any other field is refused.
 * Nothing is installed or sent when a check fails. Once installed it stands: a failed delivery is part of the answer with the retry command, never an undo.
 */
export async function renameApply(
  configDir: string,
  payload: unknown,
  now: number,
  options: {
    client?: RelayClient;
    /** Tries the peer channel before the inbox (decision 86). Absent: the inbox only. */ direct?: DirectDelivery;
    /** The daemon takes the new name of THIS machine (decision 120) in its in-memory identity. */ onSelfRenamed?: (name: string) => void;
  } = {},
): Promise<RenameApplyAnswer> {
  const p = typeof payload === 'object' && payload !== null && !Array.isArray(payload) ? (payload as Record<string, unknown>) : undefined;
  if (p === undefined || Object.keys(p).some((k) => !FIELDS.includes(k)) || FIELDS.some((k) => p[k] === undefined)) return fail('bad-payload', BAD_PAYLOAD);
  const uuid = p['uuid'];
  const documents = p['documents'];
  if (typeof uuid !== 'string' || !isUuid(uuid)) return fail('bad-payload', `"uuid" is not a uuid: ${BAD_PAYLOAD}`);
  if (typeof p['signed'] !== 'object' || p['signed'] === null || Array.isArray(p['signed'])) return fail('bad-payload', `"signed" is not a signed registration: ${BAD_PAYLOAD}`);
  if (!Array.isArray(documents) || documents.length > MAX_DOCUMENTS) return fail('bad-payload', `"documents" must be a list of at most ${MAX_DOCUMENTS} signed documents: ${BAD_PAYLOAD}`);

  if (!existsSync(adminKeyFile(configDir))) return notAdminHere(configDir);
  const self = selfOf(configDir);
  if ('ok' in self) return self;
  const pin = readAdminPin(configDir);
  const nothing = 'Nothing was installed or delivered';
  if (uuid === self.uuid) return applyToThisMachine(configDir, p, documents, now, options, self, pin, nothing);

  const network = loadNetwork(configDir, now);
  const peer = network.directory.find(uuid);
  const registrations = trustedRegistrations(configDir, now);
  const current = registrations.find((r) => r.body.uuid === uuid);
  if (peer === undefined || current === undefined) return untrusted(configDir, uuid, `${nothing}`);

  // The registration: signed by the pinned key, for this machine and this identity key, and EXACTLY the rename this machine plans from what it holds.
  const signed = p['signed'] as unknown as SignedRegistration;
  const verified = verifyRegistration(signed, { adminPublicKey: pin.adminPublicKey, now, skewSeconds: DOCUMENT_SKEW_SECONDS, notBeforeLeewaySeconds: NOT_YET_VALID_LEEWAY_SECONDS });
  if (!verified.ok) {
    return fail(
      'bad-registration',
      `the re-issued registration is refused (${verified.reason}): ${verified.message}. The page unlocked another key than the one pinned on this machine, or the registration was altered. ${nothing}`,
    );
  }
  const body = verified.body;
  if (body.uuid !== uuid) return fail('bad-registration', `the registration is for machine ${body.uuid}, not for ${uuid}: reload the page and rename again. ${nothing}`);
  const replaces = registrationReplaces(current.body, body);
  if (!replaces.ok) return fail('bad-registration', `the registration is refused (${replaces.reason}): ${replaces.message}. ${nothing}`);
  if (body.validFrom < now - MAX_BACKDATE_SECONDS) {
    return fail('bad-registration', `the registration is dated ${new Date(body.validFrom * 1000).toISOString()}, more than ${MAX_BACKDATE_SECONDS / 60} minutes ago: it is not the one the page just signed. Reload the page and rename again. ${nothing}`);
  }
  let networkAliases: Record<string, string>;
  try {
    networkAliases = networkAliasMap(configDir);
  } catch (e) {
    return fail('aliases-invalid', `${(e as Error).message}. ${nothing}`);
  }
  const machines = [...network.directory.machines().map((m) => ({ uuid: m.uuid, name: m.name })), { uuid: self.uuid, name: self.name }];
  const planned = buildRenamedRegistration({
    uuid,
    current: current.body,
    newName: body.name,
    machines,
    networkAliases,
    revokedUpTo: revokedUpToOf(configDir, uuid) ?? undefined,
    now: body.validFrom,
  });
  if (!planned.ok) return fail('refused', `${planned.message}. ${nothing}`);
  if (JSON.stringify(sortedBody(planned.body)) !== JSON.stringify(sortedBody(body))) {
    return fail(
      'bad-registration',
      `the registration is not the rename this machine plans (a rename changes the name and the serial + 1 only: same machine, same identity key, same expiry): reload the page and rename again. ${nothing}`,
    );
  }
  const retry = retryRename(body.name);
  const retryText = `Nothing was installed or delivered. Reload the page and rename again`;

  // The list of notice recipients: the one the page signed because this machine had none, else the stored one. Never replaces a stored one by an older or other one.
  let notices: SignedNoticeRecipients | undefined;
  let installNotices = false;
  if (p['noticeRecipients'] !== null) {
    try {
      notices = canonicalSignedNoticeRecipients(p['noticeRecipients']);
    } catch (e) {
      return fail('bad-notice-recipients', `the list of notice recipients is refused (${(e as Error).message}). ${nothing}`);
    }
    const checked = verifyNoticeRecipients(notices, { adminPublicKey: pin.adminPublicKey });
    if (!checked.ok) return fail('bad-notice-recipients', `the list of notice recipients is refused (${checked.reason}): ${checked.message}. ${nothing}`);
    installNotices = true;
  }
  let stored: SignedNoticeRecipients | undefined;
  try {
    stored = readNoticeRecipients(configDir, pin.adminPublicKey);
  } catch (e) {
    return fail('notice-recipients-invalid', `${(e as Error).message}. ${nothing}`);
  }
  if (notices === undefined) {
    if (stored === undefined) return fail('bad-notice-recipients', `no list of notice recipients was sent and this machine holds none: reload the page and rename again. ${nothing}`);
    notices = stored;
  } else {
    const order = compareNoticeRecipients(stored, notices);
    if (order === 'older' || (order === 'same' && stored !== undefined && stored.signature !== notices.signature)) {
      return fail('stale-notice-recipients', `this machine already holds a list of notice recipients (serial ${stored?.body.serial}) that the one the page signed (serial ${notices.body.serial}) does not replace: ${retryText}`);
    }
  }
  const noticeList = notices;

  // What this rename needs, derived HERE from what this machine holds, the new registration in place of the old one (the page is not trusted for ids).
  const after = registrations.map((r) => (r.body.uuid === uuid ? signed : r));
  const subject = signed;
  const others = after.filter((r) => r.body.uuid !== uuid && r.body.uuid !== self.uuid);
  const expected = new Map<string, Expected>();
  const peerId = (to: SignedRegistration, about: SignedRegistration): string => documentId(`v2:peer:${to.body.uuid}:${to.body.serial}:${about.body.uuid}:${about.body.serial}`);
  for (const other of others) {
    expected.set(keyOf(other.body.uuid, peerId(other, subject)), { to: named(other), kind: 'peer' });
    expected.set(keyOf(subject.body.uuid, peerId(subject, other)), { to: named(subject), kind: 'peer' });
  }
  for (const target of after) {
    if (target.body.uuid === self.uuid) continue;
    expected.set(keyOf(target.body.uuid, documentId(`v2:notice-recipients:${target.body.uuid}:${noticeList.body.serial}:${noticeList.signature}`)), { to: named(target), kind: 'notice-recipients' });
  }
  expected.set(keyOf(subject.body.uuid, documentId(`v2:self-registration:${subject.body.uuid}:${subject.body.serial}`)), { to: named(subject), kind: 'self-registration' });

  const received = receiveDocuments(documents, expected, pin.adminPublicKey, now, retryText, nothing);
  if ('ok' in received) return received;

  // Everything checks out: the rename is installed HERE first, whatever happens to the delivery. The pair secret this machine shares with the machine is kept.
  try {
    importPeer(configDir, { registration: signed, pairSecret: peer.pairSecret.toString('base64url') }, { now });
  } catch (e) {
    return fail('refused', `${(e as Error).message}. ${nothing}`);
  }
  return deliverRename(configDir, now, options, { selfUuid: self.uuid, subject, reached: others.length + 1, expected, received, noticeList, installNotices, adminPublicKey: pin.adminPublicKey, retry });
}

const keyOf = (to: string, id: string): string => `${to}:${id}`;
const named = (r: SignedRegistration): { uuid: string; name: string } => ({ uuid: r.body.uuid, name: r.body.name });

/** Verifies the envelope of every document the page signed against what this rename needs: right addressee, id and kind, once each, no longer than the relay keeps it. */
function receiveDocuments(documents: unknown[], expected: Map<string, Expected>, adminPublicKey: string, now: number, retryText: string, nothing: string): Map<string, SignedDocument> | Failure {
  const received = new Map<string, SignedDocument>();
  for (const raw of documents) {
    const addressee = (raw as { body?: { to?: unknown } } | null)?.body?.to;
    const envelope = verifyDocumentEnvelope(raw, { adminPublicKey, selfUuid: typeof addressee === 'string' ? addressee : '', now });
    if (!envelope.ok) return fail('bad-document', `a document is refused (${envelope.reason}): ${envelope.message}. ${retryText}`);
    const key = keyOf(envelope.body.to, envelope.body.id);
    const wanted = expected.get(key);
    if (wanted === undefined || wanted.kind !== envelope.kind) {
      return fail(
        'bad-document',
        `document ${envelope.body.id} (${envelope.kind}, for machine ${envelope.body.to}) is not one this rename needs: the page and this machine disagree about who is trusted here, or the document was altered. ${retryText}`,
      );
    }
    if (received.has(key)) return fail('bad-document', `document ${envelope.body.id} was sent twice. ${retryText}`);
    if (envelope.body.expiresAt - envelope.body.issuedAt > DOCUMENT_RETENTION_SECONDS) return fail('bad-document', `document ${envelope.body.id} lives longer than the relay keeps it. ${nothing}`);
    received.set(key, raw as SignedDocument);
  }
  return received;
}

interface Delivery {
  selfUuid: string;
  subject: SignedRegistration;
  /** How many machines the report counts as reached. */
  reached: number;
  expected: Map<string, Expected>;
  received: Map<string, SignedDocument>;
  noticeList: SignedNoticeRecipients | undefined;
  installNotices: boolean;
  adminPublicKey: string;
  retry: string;
}

/** Everything is installed HERE already: the delivery (direct first, then the relay inbox) never undoes it, a failure is part of the answer with the retry command. */
async function deliverRename(configDir: string, now: number, options: { client?: RelayClient; direct?: DirectDelivery }, d: Delivery): Promise<RenameApplyAnswer> {
  const { selfUuid, subject, expected, received, noticeList, installNotices, retry } = d;
  const self = { uuid: selfUuid };
  const pin = { adminPublicKey: d.adminPublicKey };
  const report = emptyReport();
  // The machines this one does not trust (registration expired, revoked) get nothing: they are named, never silently skipped.
  noteUntoldPeers(configDir, now, report);
  // The renamed machine is one more machine reached (as `distributeRename`).
  report.machines = d.reached;
  const told = new Map<string, { uuid: string; name: string }>();
  for (const want of expected.values()) told.set(want.to.uuid, want.to);
  const subjectOf = named(subject);
  // What the page did not send: no retry can fix it, it stays a failure with the CLI command in every report.
  const notSent: DistributionFailure[] = [];
  const items: RetainedItem[] = [];
  for (const [key, want] of expected) {
    const document = received.get(key);
    if (document === undefined) {
      notSent.push({
        toUuid: want.to.uuid,
        toName: want.to.name,
        kind: want.kind,
        id: undefined,
        message: `the page did not send the ${want.kind === 'notice-recipients' ? 'notice recipients' : want.kind} document for this machine (it could not be built, or it was dropped): it was not delivered`,
      });
    } else {
      items.push(want.kind === 'notice-recipients' ? { to: want.to, kind: 'notice-recipients', document, noticeList: noticeList as SignedNoticeRecipients } : { to: want.to, kind: want.kind, document });
    }
  }
  const remaining: RetainedItem[] = [];
  // A failure of this machine that a retry cannot fix (the list of notice recipients could not be kept here).
  const kept: DistributionFailure[] = [];
  const finish = (): RenameApplyAnswer => {
    const text = formatDistribution(report, 'the rename', retry);
    const machinesOut = deliveryMachines(report, [...told.values()], retry);
    keepForRetry(configDir, { kind: 'rename', subject: subjectOf, told: [...told.values()], retry, items: remaining, persistent: [...notSent, ...kept], removal: undefined, machines: machinesOut });
    return { ok: true, subject: subjectOf, failed: text.failed, report, text: { out: text.out, err: text.err }, machines: machinesOut, retry };
  };

  const access = adminRelayAccess(configDir, options.client);
  if (access === undefined) {
    report.aborted = true;
    report.failures.push({
      toUuid: self.uuid,
      toName: 'this machine',
      kind: 'machine',
      id: undefined,
      message: `the rename was NOT distributed: ${missingAdminTokenMessage(configDir, readRelayConfig(configDir)?.relayUrl)}`,
    });
    // Nothing was attempted: every document is kept, and the machines are told as not stored.
    remaining.push(...items);
    for (const want of told.values()) report.failures.push({ toUuid: want.uuid, toName: want.name, kind: 'machine', id: undefined, message: 'not told: no admin relay token' });
    return finish();
  }

  if (installNotices) {
    try {
      installNoticeRecipients(configDir, noticeList as SignedNoticeRecipients, pin.adminPublicKey);
    } catch (e) {
      const failure: DistributionFailure = { toUuid: self.uuid, toName: 'this machine', kind: 'notice-recipients', id: undefined, message: `the list of notice recipients could not be kept on this machine (${(e as Error).message})` };
      report.failures.push(failure);
      kept.push(failure);
    }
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

/**
 * The apply of the rename of THE ADMIN MACHINE (decision 120): the page signed ONE registration (same uuid and identity key, new name, serial above the one held, valid 365
 * days from its date: exactly what `buildRenamedSelfRegistration` plans from what this machine holds) and one `peer` document per trusted peer. The registration is applied
 * to THIS machine's identity file (name, serial and the registration, one atomic write), the daemon takes the name through `onSelfRenamed`, then the documents are delivered. No
 * pair secret, key or peer is touched; this machine is sent no document, and no list of notice recipients (it holds uuids, which do not change).
 */
async function applyToThisMachine(
  configDir: string,
  p: Record<string, unknown>,
  documents: unknown[],
  now: number,
  options: { client?: RelayClient; direct?: DirectDelivery; onSelfRenamed?: (name: string) => void },
  self: MachineIdentity,
  pin: ReturnType<typeof readAdminPin>,
  nothing: string,
): Promise<RenameApplyAnswer> {
  if (p['noticeRecipients'] !== null) return fail('bad-payload', `"noticeRecipients" must be null for the admin machine itself (its rename sends no list; the uuids do not change): reload the page and rename again. ${nothing}`);
  const signed = p['signed'] as unknown as SignedRegistration;
  const verified = verifyRegistration(signed, { adminPublicKey: pin.adminPublicKey, now, skewSeconds: DOCUMENT_SKEW_SECONDS, notBeforeLeewaySeconds: NOT_YET_VALID_LEEWAY_SECONDS });
  if (!verified.ok) {
    return fail(
      'bad-registration',
      `the re-issued registration is refused (${verified.reason}): ${verified.message}. The page unlocked another key than the one pinned on this machine, or the registration was altered. ${nothing}`,
    );
  }
  const body = verified.body;
  if (body.uuid !== self.uuid) return fail('bad-registration', `the registration is for machine ${body.uuid}, not for this machine ${self.uuid}: reload the page and rename again. ${nothing}`);
  const heldSerial = Math.max(readNameSerial(configDir), registeredSerial(configDir, self.uuid) ?? 0);
  const replaces = registrationReplaces({ uuid: self.uuid, identityPublicKey: self.identity.publicKey, serial: heldSerial }, body);
  if (!replaces.ok) return fail('bad-registration', `the registration is refused (${replaces.reason}): ${replaces.message}. ${nothing}`);
  if (body.validFrom < now - MAX_BACKDATE_SECONDS) {
    return fail('bad-registration', `the registration is dated ${new Date(body.validFrom * 1000).toISOString()}, more than ${MAX_BACKDATE_SECONDS / 60} minutes ago: it is not the one the page just signed. Reload the page and rename again. ${nothing}`);
  }
  let networkAliases: Record<string, string>;
  try {
    networkAliases = networkAliasMap(configDir);
  } catch (e) {
    return fail('aliases-invalid', `${(e as Error).message}. ${nothing}`);
  }
  const directory = loadNetwork(configDir, now).directory;
  const machines = [...directory.machines().map((m) => ({ uuid: m.uuid, name: m.name })), { uuid: self.uuid, name: self.name }];
  const planned = buildRenamedSelfRegistration({
    self: { uuid: self.uuid, name: self.name, identityPublicKey: self.identity.publicKey },
    adminKeyId: pin.adminKeyId,
    heldSerial,
    newName: body.name,
    machines,
    networkAliases,
    revokedUpTo: revokedUpToOf(configDir, self.uuid) ?? undefined,
    now: body.validFrom,
  });
  if (!planned.ok) return fail('refused', `${planned.message}. ${nothing}`);
  if (JSON.stringify(sortedBody(planned.body)) !== JSON.stringify(sortedBody(body))) {
    return fail(
      'bad-registration',
      `the registration is not the rename this machine plans (same machine, same identity key, the new name, a serial above the one held, valid ${SELF_RENAME_VALIDITY_DAYS} days from its date): reload the page and rename again. ${nothing}`,
    );
  }
  const retry = retryRename(body.name);
  const retryText = 'Nothing was applied or delivered. Reload the page and rename again';

  // What this rename needs: one peer document per trusted peer about the new registration (derived HERE, the page is not trusted for ids).
  const peers = trustedRegistrations(configDir, now);
  const expected = new Map<string, Expected>();
  for (const peer of peers) {
    const id = documentId(`v2:peer:${peer.body.uuid}:${peer.body.serial}:${signed.body.uuid}:${signed.body.serial}`);
    expected.set(keyOf(peer.body.uuid, id), { to: named(peer), kind: 'peer' });
  }
  const received = receiveDocuments(documents, expected, pin.adminPublicKey, now, retryText, nothing);
  if ('ok' in received) return received;

  // Everything checks out: applied HERE first, whatever happens to the delivery.
  try {
    setMachineName(configDir, body.name, body.serial, signed);
  } catch (e) {
    return fail('refused', `${(e as Error).message}. ${nothing}`);
  }
  options.onSelfRenamed?.(body.name);
  return deliverRename(configDir, now, options, { selfUuid: self.uuid, subject: signed, reached: peers.length, expected, received, noticeList: undefined, installNotices: false, adminPublicKey: pin.adminPublicKey, retry });
}

/** The body with its keys in a fixed order, so that two equal bodies compare equal whatever the order they were built in. */
function sortedBody(body: SignedRegistration['body']): Record<string, unknown> {
  return Object.fromEntries(Object.entries(body).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}
