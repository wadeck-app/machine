import { adminLoginFix, capitalized, ADMIN_TOKEN_WHY } from './adminAccess.js';
import { existsSync } from 'node:fs';
import {
  DOCUMENT_RETENTION_SECONDS,
  buildDocument,
  clockSkewProblem,
  decodeBase64urlStrict,
  derivePairSecretV2,
  documentId,
  mergeRevocations,
  pairSecretDocumentContext,
  revocationDigest,
  sealTo,
  signRevocation,
  type DeliverOutcome,
  type DocumentKind,
  type Json,
  type SignedAliases,
  type SignedDocument,
  type SignedMessageRights,
  type SignedNoticeRecipients,
  type SignedPolicy,
  type SignedPolicyOp,
  type SignedRegistration, getErrorMessage,
} from '@wadeck-app/machine-core';
import { adminKeyFile, readAdminPin } from './admin.js';
import { adminRelayError } from './adminRelay.js';
import { carryOf, carryOutcomeOf, type CarryFanOut, type OriginSidecar } from './carryOrigin.js';
import type { DirectCode, DirectDelivery, DirectRefusal } from './directDelivery.js';
import { NotInitializedError } from './errors.js';
import { isNoRelayClient, noRelayClient } from './noRelayClient.js';
import { exportMachineInfo, loadNetwork, revocationState, signAndInstallRevocation, trustedRegistrations, untoldPeers } from './network.js';
import { readAliasesList } from './aliasesStore.js';
import { readMessageRights } from './messageRightsStore.js';
import { recordNoticeSent } from './noticeRecipientsSent.js';
import { signNoticeRecipientsFor } from './noticeRecipientsStore.js';
import { createRelayClient, RelayError, type RelayClient } from './relayClient.js';
import { readRelayAdminConfig, readRelayConfig, relayAdminFile } from './relayStore.js';

// Admin side of distribution.md: after an approval, a revocation or a policy, the admin PUTs signed documents into the inbox
// of each machine concerned. Everything is derived from stored facts (registrations, serials, signatures), never from the
// clock, so that running it again produces the same ids and the same documents: it is safe to retry.
// A failure here never undoes the decision that came before it: it is reported, with the exact command that finishes the job.

export interface DistributionFailure {
  toUuid: string;
  toName: string;
  kind: DocumentKind | 'machine';
  id: string | undefined;
  message: string;
}

export interface DistributionReport {
  delivered: number;
  /** The relay already held a document under that id (`id_conflict`, or the same bytes): nothing to do. */
  alreadyThere: number;
  failures: DistributionFailure[];
  /** The relay or the token cannot be used at all: the remaining documents were not attempted. */
  aborted: boolean;
  /** Machines that were considered (each may have received several documents). */
  machines: number;
  /** Lists of notice recipients stored or already there: they ride every distribution and are not counted above, so the output stays about what the admin decided. */
  noticeLists?: number;
  /** The machines those lists were stored for (names), so the output can say it even when there is no other peer to inform. */
  noticeNames?: string[];
  /** Documents the addressee took straight over the peer channel (decision 86): they are NOT in the relay inbox. Lists of notice recipients are counted in `noticeDirectNames`. */
  direct?: Array<{ toUuid: string; toName: string; kind: DocumentKind; outcome: DeliverOutcome; handedOver?: true; ms: number }>;
  /** Documents whose direct delivery did not happen, so they went to the relay inbox: with the cause, for the one-line report. */
  fallbacks?: Array<{ toUuid: string; toName: string; kind: DocumentKind; code: DirectCode; cause: string; ms: number; refusal?: DirectRefusal }>;
  /** The machines a list of notice recipients was delivered to directly. */
  noticeDirectNames?: string[];
  /**
   * No relay and the machine could not be reached directly (relay-free.md section 10): nothing failed, the document was not delivered and is not stored anywhere. It is sealed to its
   * addressee and safe to send again: `machine admin resend` when the machine is online. Never set when a relay is configured (the inbox keeps the document).
   */
  offline?: Array<{ toUuid: string; toName: string; kind: DocumentKind; cause: string }>;
  /** Problems that do not fail the distribution (the record of what was sent could not be written): printed as `[warn]`. */
  warnings?: string[];
  /**
   * Documents handed to the carriers after the direct delivery did not take them (carriers.md WP-11). `by` are the machines that ANSWERED `carry-stored`: a claim, never proof of
   * delivery ("applied" needs the signed acknowledgement of the target). This machine keeps its own copy in addition. `note`: cause and fix when no other machine holds it.
   */
  held?: Array<{ toUuid: string; toName: string; kind: DocumentKind; id: string; by: string[]; refusals: Array<{ name: string; cause: string }>; note?: string }>;
}

export interface Sender {
  client: RelayClient;
  adminPrivateKeyPkcs8: Uint8Array;
  /** The admin machine, bound into the seal context; null when it has no identity. */
  adminUuid: string | null;
  /** Epoch seconds. Only used to refuse an already expired document and to date a freshly signed revocation. */
  now: () => number;
  /**
   * The config directory of this admin machine: where the registrations (and so the identity keys the documents are sealed to) are read.
   * Needed to seal a document for a machine that is not already named by the caller (a policy); `adminRelayAccess` records it for the
   * client it makes, so a caller that took its client from there need not repeat it.
   */
  configDir?: string;
  /**
   * Tries the authenticated peer channel BEFORE the relay inbox, with the same sealed document (decision 86). Absent: the inbox only. Never throws; a delivery
   * that did not happen returns its cause and the document goes to the inbox exactly as before.
   */
  direct?: DirectDelivery;
  /** Called once, BEFORE the first delivery, with the names of the machines that will be tried: the caller prints a progress line at once (a delivery can take seconds). Absent: silent as before. */
  onPlan?: (names: string[]) => void;
  /**
   * Hands a document the addressee did not take to the other trusted machines and keeps this machine's copy (carriers.md WP-11). Absent: the one registered by `directDeliveryFor` for
   * this `direct` (every real command), else none (tests with a fake `direct`). Never throws.
   */
  carry?: CarryFanOut;
}

/**
 * What delivering an ALREADY BUILT document needs: the relay client, the optional peer channel and the clock. The admin private key is not part of it, so the
 * daemon (which never holds an unlocked key) can deliver documents the page signed, through the very same `put`.
 */
export type DeliveryContext = Pick<Sender, 'client' | 'direct' | 'now' | 'configDir' | 'adminUuid' | 'carry'>;

// The config directory a client was made for (see `adminRelayAccess`): lets `distributePolicy` find the registration of its target
// without the caller repeating the directory.
const clientConfigDir = new WeakMap<RelayClient, string>();

export interface Recipient {
  uuid: string;
  name: string;
}

/** A rename tells only the machines this one trusts: the others are named in the report (warning), never silently skipped. */
export function noteUntoldPeers(configDir: string, now: number, report: DistributionReport): void {
  const untold = untoldPeers(configDir, now);
  if (untold.length === 0) {
    return;
  }
  const names = untold.map((p) => `${p.name} (${p.cause})`).join(', ');
  (report.warnings ??= []).push(`not told: ${names}: this machine does not trust their registration, so they receive nothing. If one should know the new name, enroll it again (\`machine join\` there, then \`machine admin approve\` here)`);
}

export const emptyReport = (): DistributionReport => ({ delivered: 0, alreadyThere: 0, failures: [], aborted: false, machines: 0 });

/** The identity of the admin machine, or null when it has none (`machine init` was never run here). */
export function adminMachineIdentity(configDir: string): { uuid: string; name: string } | null {
  try {
    const info = exportMachineInfo(configDir);
    return { uuid: info.uuid, name: info.name };
  } catch (e) {
    if (e instanceof NotInitializedError) {
      return null;
    }
    throw e;
  }
}

export function adminMachineUuid(configDir: string): string | null {
  return adminMachineIdentity(configDir)?.uuid ?? null;
}

/** The machines whose clock skew was already told, per distribution report. */
const skewTold = new WeakMap<DistributionReport, Set<string>>();

type CarryHandOver = Awaited<ReturnType<CarryFanOut['handOver']>>;

/** The one hand-over to the carriers: asks the fan-out, records what it said in the report. A failure is a warning with its cause, never silent and never a failure of the distribution. */
async function handToCarriers(sender: DeliveryContext, report: DistributionReport, to: Recipient, kind: DocumentKind, document: SignedDocument, attempt: Extract<Awaited<ReturnType<DirectDelivery>>, { ok: false }>, origin: OriginSidecar | undefined): Promise<CarryHandOver | undefined> {
  const carry = sender.carry ?? carryOf(sender.direct);
  if (carry === undefined) {
    return undefined;
  }
  const outcome = carryOutcomeOf(attempt);
  if (outcome === undefined) {
    return undefined;
  }
  let handed: CarryHandOver;
  try {
    handed = await carry.handOver({ to, document, outcome, ...(origin !== undefined ? { sidecar: origin } : {}) });
  } catch (e) {
    (report.warnings ??= []).push(`could not hand the ${kind} document of ${to.name} to the other machines (${(e as Error).message}): only the relay, if there is one, keeps it`);
    return undefined;
  }
  if (!handed.carried) {
    return handed;
  }
  (report.held ??= []).push({
    toUuid: to.uuid,
    toName: to.name,
    kind,
    id: document.body.id,
    by: handed.holders.map((h) => h.name),
    refusals: handed.refusals.map((r) => ({ name: r.name, cause: r.cause })),
    ...(handed.noPeer && handed.message !== '' ? { note: handed.message } : {}),
  });
  if (handed.problem !== undefined) {
    (report.warnings ??= []).push(`this machine could not keep its own copy of the ${kind} document for ${to.name}: ${handed.problem}`);
  }
  return handed;
}

/** Build and send one document. Returns false when the rest must not be attempted (the relay cannot be used at all). */
export async function put(sender: DeliveryContext, report: DistributionReport, to: Recipient, kind: DocumentKind, build: () => SignedDocument, origin?: OriginSidecar): Promise<boolean> {
  let document: SignedDocument;
  try {
    document = build();
  } catch (e) {
    report.failures.push({ toUuid: to.uuid, toName: to.name, kind, id: undefined, message: (e as Error).message });
    return true;
  }
  // What the carriers said about this document (set after a failed direct delivery).
  let handedOver: CarryHandOver | undefined;
  // Direct delivery first: the very same document, sealed to the addressee. Only an acknowledged installation counts; anything else is a fallback.
  if (sender.direct !== undefined) {
    let attempt: Awaited<ReturnType<DirectDelivery>>;
    try {
      attempt = await sender.direct(to, document);
    } catch (e) {
      attempt = { ok: false, code: 'unreachable', cause: (e as Error).message, ms: 0 };
    }
    // The target says its own clock in its answer: a skew above 30 s is told once (decision 88). A refusal already carries it in its cause.
    const skew = attempt.ok ? clockSkewProblem(to.name, attempt.peerNow, sender.now()) : undefined;
    // Once per machine, not per text: the text carries seconds of the sender clock, so two documents of one distribution can word it differently.
    const told = skewTold.get(report) ?? new Set<string>();
    if (skew !== undefined && !told.has(to.uuid)) {
      told.add(to.uuid);
      skewTold.set(report, told);
      (report.warnings ??= []).push(skew);
    }
    if (attempt.ok) {
      if (kind === 'notice-recipients') {
        report.noticeLists = (report.noticeLists ?? 0) + 1;
        (report.noticeDirectNames ??= []).push(to.name);
      } else {
        (report.direct ??= []).push({ toUuid: to.uuid, toName: to.name, kind, outcome: attempt.outcome, ...(attempt.handedOver === true ? { handedOver: true as const } : {}), ms: attempt.ms });
      }
      return true;
    }
    (report.fallbacks ??= []).push({ toUuid: to.uuid, toName: to.name, kind, code: attempt.code, cause: attempt.cause, ms: attempt.ms, ...(attempt.refusal !== undefined ? { refusal: attempt.refusal } : {}) });
    // THE place where a document nobody took is handed to the carriers (carriers.md WP-11): every distribution path ends here. The relay inbox below is tried as before.
    handedOver = await handToCarriers(sender, report, to, kind, document, attempt, origin);
  }
  try {
    await sender.client.putInboxDocument(to.uuid, document);
    if (kind === 'notice-recipients') {
      report.noticeLists = (report.noticeLists ?? 0) + 1;
      (report.noticeNames ??= []).push(to.name);
    }
    else {
      report.delivered++;
    }
    return true;
  } catch (raw) {
    if (raw instanceof RelayError && raw.code === 'id_conflict') {
      if (kind === 'notice-recipients') {
        report.noticeLists = (report.noticeLists ?? 0) + 1;
        (report.noticeNames ??= []).push(to.name);
      }
      else {
        report.alreadyThere++;
      }
      return true;
    }
    // No relay (relay-free.md section 10): a machine that could not be dialled is offline, which is not a failure of what was decided; one that answered and refused is.
    if (raw instanceof RelayError && raw.code === 'no_relay' && report.fallbacks !== undefined) {
      const tried = [...report.fallbacks].reverse().find((f) => f.toUuid === to.uuid && f.kind === kind);
      if (tried !== undefined && (tried.code === 'unreachable' || tried.code === 'no-answer')) {
        report.fallbacks.splice(report.fallbacks.lastIndexOf(tried), 1);
        // Another machine said it holds it: not offline, it is reported as held (a claim). Nobody else holds it: today's line, this machine keeps its copy.
        if (handedOver !== undefined && handedOver.holders.length > 0) {
          return true;
        }
        (report.offline ??= []).push({ toUuid: to.uuid, toName: to.name, kind, cause: tried.cause });
        return true;
      }
      report.failures.push({ toUuid: to.uuid, toName: to.name, kind, id: document.body.id, message: tried === undefined ? (adminRelayError(raw) as Error).message : `${tried.cause} (no relay is configured to keep the document)` });
      return true;
    }
    const message = (adminRelayError(raw) as Error).message;
    report.failures.push({ toUuid: to.uuid, toName: to.name, kind, id: document.body.id, message });
    // An unusable token or an unreachable relay fails every document the same way: say it once.
    if (raw instanceof RelayError && (raw.status === 401 || raw.status === 0)) {
      report.aborted = true;
      return false;
    }
    return true;
  }
}

function peerDocument(sender: Sender, to: SignedRegistration, about: SignedRegistration, secret: string): SignedDocument {
  // From the two registrations only: a retry builds the same dates.
  const issuedAt = Math.max(to.body.validFrom, about.body.validFrom);
  const expiresAt = Math.min(issuedAt + DOCUMENT_RETENTION_SECONDS, to.body.validTo, about.body.validTo);
  if (expiresAt <= sender.now()) {
    throw new Error(`the registration of "${to.body.name}" or of "${about.body.name}" is older than the 30 days the relay keeps a document, or has expired: approve the machine again (or \`machine admin register\`) instead of distributing it`);
  }
  const sealedPairSecret = sealTo(to.body.identityPublicKey, decodeBase64urlStrict(secret, 32, 'pair secret'), pairSecretDocumentContext(sender.adminUuid, to.body.uuid, about.body.uuid));
  // The whole payload is sealed to the addressee as well (decision 78): the relay learns the type, the addressee and the size, nothing else.
  // `v2:` keeps this id apart from the one an older build gave the same content in clear: a clear document still waiting in an inbox under the
  // old id must not make the relay answer id_conflict for the sealed one.
  return buildDocument(
    {
      kind: 'peer',
      to: to.body.uuid,
      id: documentId(`v2:peer:${to.body.uuid}:${to.body.serial}:${about.body.uuid}:${about.body.serial}`),
      issuedAt,
      expiresAt,
      payload: { registration: about, sealedPairSecret, adminUuid: sender.adminUuid } as unknown as Json,
      recipientIdentityPublicKey: to.body.identityPublicKey,
    },
    sender.adminPrivateKeyPkcs8,
  );
}

/**
 * Tell every other trusted peer of this admin about `subjectUuid`, and tell the subject about each of them, with ONE fresh pair
 * secret per pair (derived from the admin key, so a retry seals the same secret). The admin's own pair secrets are never handed on.
 */
export async function distributeMachine(configDir: string, subjectUuid: string, sender: Sender, options: { /** Also send the stored network aliases and message rights to the subject (decision 116, distributed-mode.md step 6). Default true; a rename passes false (the machine already holds them). */ aliases?: boolean } = {}): Promise<DistributionReport> {
  const report = emptyReport();
  const registrations = trustedRegistrations(configDir, sender.now());
  const subject = registrations.find((r) => r.body.uuid === subjectUuid);
  if (!subject) {
    throw new Error(`machine ${subjectUuid} is not a trusted peer of this machine: only a machine this one trusts can be distributed (see \`machine status\`)`);
  }
  const others = registrations.filter((r) => r.body.uuid !== subjectUuid);
  report.machines = others.length;
  sender.onPlan?.(registrations.filter((r) => r.body.uuid !== sender.adminUuid).map((r) => r.body.name));
  for (const other of others) {
    const secret = derivePairSecretV2(sender.adminPrivateKeyPkcs8, { uuid: subject.body.uuid, serial: subject.body.serial }, { uuid: other.body.uuid, serial: other.body.serial });
    // About the new machine, to the old one; then about the old one, to the new machine.
    if (!(await put(sender, report, { uuid: other.body.uuid, name: other.body.name }, 'peer', () => peerDocument(sender, other, subject, secret)))) {
      break;
    }
    if (!(await put(sender, report, { uuid: subject.body.uuid, name: subject.body.name }, 'peer', () => peerDocument(sender, subject, other, secret)))) {
      break;
    }
  }
  if (!report.aborted) {
    await sendNoticeRecipients(sender, report, registrations.map((r) => ({ uuid: r.body.uuid, name: r.body.name })));
  }
  if (!report.aborted && options.aliases !== false) {
    await sendStoredAliases(configDir, sender, report, subject);
  }
  if (!report.aborted && options.aliases !== false) {
    await sendStoredMessageRights(configDir, sender, report, subject);
  }
  return report;
}

function selfRegistrationDocument(sender: Sender, registration: SignedRegistration): SignedDocument {
  // From the registration only: a retry builds the same id and the same dates.
  const issuedAt = registration.body.validFrom;
  const expiresAt = Math.min(issuedAt + DOCUMENT_RETENTION_SECONDS, registration.body.validTo);
  if (expiresAt <= sender.now()) {
    throw new Error(`the registration of "${registration.body.name}" is older than the 30 days the relay keeps a document, or has expired: the machine can no longer be told its new name this way. Run \`machine admin approve\` for it (it renews the registration and carries the name)`);
  }
  return buildDocument(
    {
      kind: 'self-registration',
      to: registration.body.uuid,
      id: documentId(`v2:self-registration:${registration.body.uuid}:${registration.body.serial}`),
      issuedAt,
      expiresAt,
      payload: { registration } as unknown as Json,
      recipientIdentityPublicKey: registration.body.identityPublicKey,
    },
    sender.adminPrivateKeyPkcs8,
  );
}

/**
 * After a rename (decision 114): the other peers learn the re-issued registration of the subject and the subject learns theirs, exactly as after an
 * approval (`distributeMachine`: pair secrets derived from the new serial), and the subject also receives its OWN registration so that it takes its new name.
 * Safe to run again: ids and dates come from the registrations.
 */
export async function distributeRename(configDir: string, subjectUuid: string, sender: Sender): Promise<DistributionReport> {
  const report = await distributeMachine(configDir, subjectUuid, sender, { aliases: false });
  noteUntoldPeers(configDir, sender.now(), report);
  // The renamed machine is one more machine reached: without it a rename of a network of two would say "no other peer to inform".
  report.machines += 1;
  if (report.aborted) {
    return report;
  }
  const subject = trustedRegistrations(configDir, sender.now()).find((r) => r.body.uuid === subjectUuid);
  if (subject === undefined) {
    throw new Error(`machine ${subjectUuid} is not a trusted peer of this machine: only a machine this one trusts can be told its new name (see \`machine status\`)`);
  }
  await put(sender, report, { uuid: subject.body.uuid, name: subject.body.name }, 'self-registration', () => selfRegistrationDocument(sender, subject));
  return report;
}

/**
 * After the admin machine renamed ITSELF (decision 120): every trusted peer learns the new registration of this machine as a normal `peer` document, the pair secret
 * it already shares with this machine sealed again UNCHANGED (a secret derived from the new serial would leave this machine, which keeps the one it has, and a peer that
 * sleeps disagreeing: sessions would break). Nothing is sent to this machine (it applied its own registration) and no notice list (it holds uuids, which do not change).
 * Safe to run again: ids and dates come from the registrations.
 */
export async function distributeSelfRename(configDir: string, renamed: SignedRegistration, sender: Sender): Promise<DistributionReport> {
  const report = emptyReport();
  noteUntoldPeers(configDir, sender.now(), report);
  const directory = loadNetwork(configDir, sender.now()).directory;
  const peers = trustedRegistrations(configDir, sender.now());
  report.machines = peers.length;
  for (const peer of peers) {
    const known = directory.find(peer.body.uuid);
    if (!known) {
      continue;
    }
    const secret = known.pairSecret.toString('base64url');
    if (!(await put(sender, report, { uuid: peer.body.uuid, name: peer.body.name }, 'peer', () => peerDocument(sender, peer, renamed, secret)))) {
      break;
    }
  }
  return report;
}

/**
 * The admin machine renewed its own registration: tell every trusted peer about the new one (a higher serial replaces the old one there).
 * The pair secret each peer already shares with this machine is sealed again, unchanged: a new one would leave this machine and that peer
 * disagreeing, since this machine keeps the secret it already has.
 */
export async function distributeAdminRenewal(configDir: string, renewed: SignedRegistration, sender: Sender): Promise<DistributionReport> {
  const report = emptyReport();
  const directory = loadNetwork(configDir, sender.now()).directory;
  const peers = trustedRegistrations(configDir, sender.now());
  report.machines = peers.length;
  sender.onPlan?.(peers.filter((p) => p.body.uuid !== sender.adminUuid).map((p) => p.body.name));
  for (const peer of peers) {
    const known = directory.find(peer.body.uuid);
    if (!known) {
      continue;
    }
    const secret = known.pairSecret.toString('base64url');
    if (!(await put(sender, report, { uuid: peer.body.uuid, name: peer.body.name }, 'peer', () => peerDocument(sender, peer, renewed, secret)))) {
      break;
    }
  }
  if (!report.aborted) {
    await sendNoticeRecipients(sender, report, peers.map((p) => ({ uuid: p.body.uuid, name: p.body.name })));
  }
  return report;
}

/**
 * Sign the revocation list of this machine (every machine revoked here) and PUT it to every machine this one still trusts, then remove the
 * revoked machine from the relay (address record, owner binding, inbox). Peers learn of the revocation through the document, not through the relay.
 */
export async function distributeRevocation(configDir: string, revokedUuid: string, revokedName: string, sender: Sender): Promise<DistributionReport> {
  const report = emptyReport();
  const pin = readAdminPin(configDir);
  const network = loadNetwork(configDir, sender.now());
  if (!network.revocations.some((r) => r.uuid === revokedUuid)) {
    throw new Error(`machine ${revokedUuid} is not revoked on this machine: nothing to distribute (\`machine admin revoke <machine>\` revokes it)`);
  }
  // A list this machine already signed for exactly these revocations is sent again as it is (a retry is idempotent, peers and admin agree on its
  // version). Only when none covers them exactly is a new union signed, with a version above the held ones, and installed here in the same locked step.
  const wanted = revocationDigest(network.revocations);
  let signed = revocationState(configDir).lists.find((l) => revocationDigest(l.body.entries) === wanted);
  if (signed === undefined) {
    signed = signAndInstallRevocation(configDir, ({ entries, version }) =>
      signRevocation({ v: 1, adminKeyId: pin.adminKeyId, issuedAt: Math.max(sender.now(), version + 1), entries: mergeRevocations(entries, network.revocations) }, sender.adminPrivateKeyPkcs8),
    ).signed;
  }
  const recipients = trustedRegistrations(configDir, sender.now()).filter((r) => r.body.uuid !== revokedUuid);
  report.machines = recipients.length;
  for (const r of recipients) {
    const to = { uuid: r.body.uuid, name: r.body.name };
    const next = await put(sender, report, to, 'revocation', () =>
      buildDocument(
        {
          kind: 'revocation',
          to: to.uuid,
          id: documentId(`v2:revocation:${to.uuid}:${signed.signature}`),
          issuedAt: signed.body.issuedAt,
          expiresAt: signed.body.issuedAt + DOCUMENT_RETENTION_SECONDS,
          payload: signed as unknown as Json,
          recipientIdentityPublicKey: r.body.identityPublicKey,
        },
        sender.adminPrivateKeyPkcs8,
      ),
    );
    if (!next) {
      return report;
    }
  }
  await sendNoticeRecipients(sender, report, recipients.map((r) => ({ uuid: r.body.uuid, name: r.body.name })));
  await removeRevokedFromRelay(sender.client, report, revokedUuid, revokedName);
  return report;
}

/**
 * Remove the revoked machine from the relay (address record, owner binding, inbox). A failure is a line of the report (the revocation stands), and a refused token
 * or an unreachable relay aborts the rest. Shared by `machine admin revoke` and the revocation made from the page.
 */
export async function removeRevokedFromRelay(client: RelayClient, report: DistributionReport, revokedUuid: string, revokedName: string): Promise<void> {
  // No admin relay token: nothing can be removed now. With no relay at all there is nothing to remove; with a relay the record stays there until the token exists, and it is said.
  if (isNoRelayClient(client)) {
    const configDir = clientConfigDir.get(client);
    if (configDir !== undefined && readRelayConfig(configDir) !== undefined) {
      (report.warnings ??= []).push(`the relay may still hold the record of "${revokedName}" (address, owner binding, inbox): it is NOT removed, this machine has no admin relay token. After \`machine admin login\`, run \`machine admin resend ${revokedUuid}\` (it removes it)`);
    }
    return;
  }
  try {
    await client.deleteMachine(revokedUuid);
  } catch (raw) {
    const e = adminRelayError(raw) as Error;
    report.failures.push({ toUuid: revokedUuid, toName: revokedName, kind: 'machine', id: undefined, message: `could not remove "${revokedName}" from the relay: ${getErrorMessage(e)}` });
    if (raw instanceof RelayError && (raw.status === 401 || raw.status === 0)) {
      report.aborted = true;
    }
  }
}

/** PUT a policy signed by this admin to its target. */
export async function distributePolicy(signed: SignedPolicy, sender: Sender): Promise<DistributionReport> {
  const report = emptyReport();
  report.machines = 1;
  const to = { uuid: signed.body.target, name: nameOfRecipient(sender, signed.body.target) };
  await put(sender, report, to, 'policy', () => {
    const issuedAt = signed.body.issuedAt;
    const expiresAt = Math.min(issuedAt + DOCUMENT_RETENTION_SECONDS, signed.body.notAfter);
    if (expiresAt <= sender.now()) {
      throw new Error(`the policy could be applied until ${new Date(signed.body.notAfter * 1000).toISOString()}, which has passed: sign it again`);
    }
    return buildDocument(
      {
        kind: 'policy',
        to: to.uuid,
        id: documentId(`v2:policy:${to.uuid}:${signed.body.version}:${signed.signature}`),
        issuedAt,
        expiresAt,
        payload: signed as unknown as Json,
        recipientIdentityPublicKey: recipientKeyOf(sender, to.uuid),
      },
      sender.adminPrivateKeyPkcs8,
    );
  }, { kind: 'policy', policy: signed.body });
  // A policy that could not be sent (too large, expired) sends nothing else: the owner fixes it first.
  if (!report.aborted && report.failures.length === 0) {
    await sendNoticeRecipients(sender, report, [to]);
  }
  return report;
}

/**
 * A signed restriction op (policy-deltas-candidate.md 2): ONE document of kind `policy-op` to its target, direct first, then the relay inbox. The document id derives from the
 * op id, so sending again is the same document (the relay answers `id_conflict`, counted as already there). The list of notice recipients does NOT ride an op: it rides policies.
 */
export async function distributePolicyOp(signed: SignedPolicyOp, sender: Sender): Promise<DistributionReport> {
  const report = emptyReport();
  report.machines = 1;
  const to = { uuid: signed.body.target, name: nameOfRecipient(sender, signed.body.target) };
  await put(sender, report, to, 'policy-op', () => {
    const issuedAt = signed.body.issuedAt;
    const expiresAt = Math.min(issuedAt + DOCUMENT_RETENTION_SECONDS, signed.body.notAfter);
    if (expiresAt <= sender.now()) {
      throw new Error(`the restriction could be applied until ${new Date(signed.body.notAfter * 1000).toISOString()}, which has passed: sign it again (a new restriction with a new window)`);
    }
    return buildDocument(
      {
        kind: 'policy-op',
        to: to.uuid,
        id: documentId(`v2:policy-op:${to.uuid}:${signed.body.id}`),
        issuedAt,
        expiresAt,
        payload: signed as unknown as Json,
        recipientIdentityPublicKey: recipientKeyOf(sender, to.uuid),
      },
      sender.adminPrivateKeyPkcs8,
    );
  });
  return report;
}

/**
 * The list of machines that receive request notices (request-notices.md, decision 84), sealed to each machine this distribution reaches. It rides the
 * unlocked admin key of the command that called: no new passphrase, no new command. The list is `[this machine]` until `machine admin notify-to` or
 * another admin machine set one; a distribution never replaces a stored list. When the admin machine has no identity (it is not a machine of the
 * network) or the config directory is unknown (unit tests of this module), there is nothing to send.
 */
async function sendNoticeRecipients(sender: Sender, report: DistributionReport, targets: Recipient[]): Promise<void> {
  const configDir = sender.configDir ?? clientConfigDir.get(sender.client);
  if (configDir === undefined || sender.adminUuid === null) {
    return;
  }
  let signed: SignedNoticeRecipients;
  try {
    signed = signNoticeRecipientsFor(configDir, { adminPrivateKeyPkcs8: sender.adminPrivateKeyPkcs8, adminPublicKey: readAdminPin(configDir).adminPublicKey, selfUuid: sender.adminUuid, now: sender.now() });
  } catch (e) {
    report.failures.push({ toUuid: sender.adminUuid, toName: 'this machine', kind: 'notice-recipients', id: undefined, message: `the list of machines that receive request notices could not be signed: ${(e as Error).message}` });
    return;
  }
  await putNoticeRecipients(sender, report, signed, targets);
}

/** The command that sends the network aliases again (after a failed sending). */
export const RETRY_ALIASES = 'machine admin alias send';

/**
 * The network aliases (decision 116): the signed list sealed to every trusted machine except this admin machine (it holds the file). The id comes from the
 * list (addressee, serial, signature), so sending the same list again is idempotent: the relay answers `id_conflict`, counted as already there.
 */
function aliasesDocument(sender: Sender, signed: SignedAliases, target: SignedRegistration): SignedDocument {
  const now = sender.now();
  return buildDocument(
    {
      kind: 'aliases',
      to: target.body.uuid,
      id: documentId(`v2:aliases:${target.body.uuid}:${signed.body.serial}:${signed.signature}`),
      issuedAt: now,
      expiresAt: now + DOCUMENT_RETENTION_SECONDS,
      payload: signed as unknown as Json,
      recipientIdentityPublicKey: target.body.identityPublicKey,
    },
    sender.adminPrivateKeyPkcs8,
  );
}

/**
 * Approval and `machine admin resend <machine>` (decision 116, D-alias-on-approval): the STORED admin-signed list is sealed to `subject` so that a machine
 * enrolled after an alias was set resolves names like the rest of the network. It signs and changes nothing (hard rule 4); no stored list means nothing to send and
 * nothing said. The admin machine holds the file itself. A stored list that cannot be read is a failure line naming the file and the fix, never a silent skip.
 */
async function sendStoredAliases(configDir: string, sender: Sender, report: DistributionReport, subject: SignedRegistration): Promise<void> {
  if (sender.adminUuid === subject.body.uuid) {
    return;
  }
  let signed: SignedAliases | undefined;
  try {
    signed = readAliasesList(configDir, readAdminPin(configDir).adminPublicKey);
  } catch (e) {
    report.failures.push({ toUuid: subject.body.uuid, toName: subject.body.name, kind: 'aliases', id: undefined, message: `the network aliases could not be sent to "${subject.body.name}": ${(e as Error).message}` });
    return;
  }
  if (signed === undefined) {
    return;
  }
  const list = signed;
  await put(sender, report, { uuid: subject.body.uuid, name: subject.body.name }, 'aliases', () => aliasesDocument(sender, list, subject));
}

export async function distributeAliases(configDir: string, signed: SignedAliases, sender: Sender): Promise<DistributionReport> {
  const report = emptyReport();
  const targets = trustedRegistrations(configDir, sender.now()).filter((r) => r.body.uuid !== sender.adminUuid);
  report.machines = targets.length;
  for (const target of targets) {
    const to = { uuid: target.body.uuid, name: target.body.name };
    const next = await put(sender, report, to, 'aliases', () => aliasesDocument(sender, signed, target));
    if (!next) {
      break;
    }
  }
  return report;
}

/** The command that sends the stored message rights again (to one machine) after a failed or partial sending: `distribute` sends the stored manifest with the rest. */
export const RETRY_MESSAGE_RIGHTS = 'machine admin resend <machine>';

/**
 * The message-rights manifest (distributed-mode.md step 6, hard rules 3 and 4): the admin-signed manifest sealed to one machine. The id comes from the manifest
 * (addressee, serial, signature): sending the same manifest again is idempotent (the relay answers `id_conflict`, counted as already there). A receiver installs it
 * only when the pinned admin key signed it and its serial is higher than the held one.
 */
function messageRightsDocument(sender: Sender, signed: SignedMessageRights, target: SignedRegistration): SignedDocument {
  const now = sender.now();
  return buildDocument(
    {
      kind: 'message-rights',
      to: target.body.uuid,
      id: documentId(`v2:message-rights:${target.body.uuid}:${signed.body.serial}:${signed.signature}`),
      issuedAt: now,
      expiresAt: now + DOCUMENT_RETENTION_SECONDS,
      payload: signed as unknown as Json,
      recipientIdentityPublicKey: target.body.identityPublicKey,
    },
    sender.adminPrivateKeyPkcs8,
  );
}

/** The STORED manifest, sealed to `subject` (an approval, `machine admin resend <machine>`): it signs and changes nothing. No stored manifest: nothing to send. An unreadable one is a failure line with the file and the fix. */
async function sendStoredMessageRights(configDir: string, sender: Sender, report: DistributionReport, subject: SignedRegistration): Promise<void> {
  if (sender.adminUuid === subject.body.uuid) {
    return;
  }
  let signed: SignedMessageRights | undefined;
  try {
    signed = readMessageRights(configDir, readAdminPin(configDir).adminPublicKey);
  } catch (e) {
    report.failures.push({ toUuid: subject.body.uuid, toName: subject.body.name, kind: 'message-rights', id: undefined, message: `the message rights could not be sent to "${subject.body.name}": ${(e as Error).message}` });
    return;
  }
  if (signed === undefined) {
    return;
  }
  const manifest = signed;
  await put(sender, report, { uuid: subject.body.uuid, name: subject.body.name }, 'message-rights', () => messageRightsDocument(sender, manifest, subject));
}

/** Every trusted machine except this admin machine (it holds the file) gets the signed manifest: directly first, then through the relay inbox. */
export async function distributeMessageRights(configDir: string, signed: SignedMessageRights, sender: Sender): Promise<DistributionReport> {
  const report = emptyReport();
  const targets = trustedRegistrations(configDir, sender.now()).filter((r) => r.body.uuid !== sender.adminUuid);
  report.machines = targets.length;
  sender.onPlan?.(targets.map((r) => r.body.name));
  for (const target of targets) {
    const next = await put(sender, report, { uuid: target.body.uuid, name: target.body.name }, 'message-rights', () => messageRightsDocument(sender, signed, target));
    if (!next) {
      break;
    }
  }
  return report;
}

/** Seal and PUT one signed list to each target (the admin machine itself has no use for it). */
export async function putNoticeRecipients(sender: Sender, report: DistributionReport, signed: SignedNoticeRecipients, targets: Recipient[]): Promise<void> {
  for (const to of targets) {
    if (to.uuid === sender.adminUuid) {
      continue;
    }
    const next = await putNoticeDocument(sender, report, to, signed, () => {
      const now = sender.now();
      return buildDocument(
        {
          kind: 'notice-recipients',
          to: to.uuid,
          id: documentId(`v2:notice-recipients:${to.uuid}:${signed.body.serial}:${signed.signature}`),
          issuedAt: now,
          expiresAt: now + DOCUMENT_RETENTION_SECONDS,
          payload: signed as unknown as Json,
          recipientIdentityPublicKey: recipientKeyOf(sender, to.uuid),
        },
        sender.adminPrivateKeyPkcs8,
      );
    });
    if (!next) {
      return;
    }
  }
}

/**
 * Send one document of a list of notice recipients (built here, or by the page and verified by the daemon) and record what this machine sent. Returns false when
 * the rest must not be attempted. Shared by the CLI and by the approval from the page, so both report and record the same way.
 */
export async function putNoticeDocument(sender: DeliveryContext, report: DistributionReport, to: Recipient, signed: SignedNoticeRecipients, build: () => SignedDocument): Promise<boolean> {
  const before = report.noticeLists ?? 0;
  const next = await put(sender, report, to, 'notice-recipients', build, { kind: 'notice-recipients', noticeList: signed });
  // What this machine sent, for `machine admin notify-to --list` and the Machines page; display only, a failure to write it is a warning.
  const recordDir = sender.configDir ?? clientConfigDir.get(sender.client);
  if (recordDir !== undefined) {
    try {
      recordNoticeSent(recordDir, to.uuid, { serial: signed.body.serial, at: sender.now(), stored: (report.noticeLists ?? 0) > before });
    } catch (e) {
      (report.warnings ??= []).push((e as Error).message);
    }
  }
  return next;
}

/** The name this admin machine knows `uuid` by (from its registration), else the uuid itself: what a message to the person calls the machine. */
function nameOfRecipient(sender: Sender, uuid: string): string {
  const configDir = sender.configDir ?? clientConfigDir.get(sender.client);
  if (configDir === undefined) {
    return uuid;
  }
  try {
    return trustedRegistrations(configDir, sender.now()).find((r) => r.body.uuid === uuid)?.body.name ?? uuid;
  } catch {
    return uuid;
  }
}

/**
 * The identity key a document for `uuid` is sealed to: from the registration this admin machine holds for it. There is no other source and no
 * plaintext fallback: when the machine is unknown here, nothing is sent and the message says how to fix it.
 */
function recipientKeyOf(sender: Sender, uuid: string): string {
  const configDir = sender.configDir ?? clientConfigDir.get(sender.client);
  if (configDir === undefined) {
    throw new Error('internal: the config directory of the admin machine is unknown, so the registration of the addressee cannot be read to seal the document to it. Nothing was sent (there is no plaintext mode)');
  }
  const registration = trustedRegistrations(configDir, sender.now()).find((r) => r.body.uuid === uuid);
  if (registration === undefined) {
    throw new Error(
      `this machine holds no valid registration for machine ${uuid}, so the document cannot be sealed to its identity key, and documents are never sent in plaintext (the relay must not read them). Approve the machine here first (\`machine admin approve\`), or run this command on the admin machine that approved it. Nothing was sent`,
    );
  }
  return registration.body.identityPublicKey;
}

export interface AdminRelayAccess {
  client: RelayClient;
  /** Absent when there is no admin token (`relayFree`). */
  relayUrl: string | undefined;
  /**
   * No admin relay token on this machine (relay-free.md section 10): `client` refuses every call with `no_relay`, so a document goes to the peers that can be dialled and the others are named
   * as offline with the command that sends them later. Every admin command still signs with the admin key and its passphrase; only the way the documents travel changes.
   */
  relayFree: boolean;
}

/**
 * The relay access of the admin commands: the admin token of this machine as a client, or, when `machine admin login` was never run, a relay-free access (never undefined). An injected
 * client is used only with a token: without one a double must never be called, like a real relay.
 */
export function adminRelayAccess(configDir: string, injected?: RelayClient): AdminRelayAccess {
  const config = readRelayAdminConfig(configDir);
  if (config === undefined) {
    const client = noRelayClient();
    clientConfigDir.set(client, configDir);
    return { client, relayUrl: undefined, relayFree: true };
  }
  const client = injected ?? createRelayClient({ baseUrl: config.relayUrl, token: config.token });
  clientConfigDir.set(client, configDir);
  return { client, relayUrl: config.relayUrl, relayFree: false };
}

export const noAdminRelayTokenMessage = (configDir: string): string =>
  `no admin relay token on this machine (${relayAdminFile(configDir)} does not exist): ${ADMIN_TOKEN_WHY}. ${capitalized(adminLoginFix())}`;

export function requireAdminKeyFile(configDir: string): void {
  if (!existsSync(adminKeyFile(configDir))) {
    throw new Error(`this machine has no admin key (${adminKeyFile(configDir)} does not exist): run \`machine admin init\` here, or run this command on the machine that holds the admin key`);
  }
}

/**
 * The relay this machine joined when it has NO admin token (the offline machines then wait for `machine admin login`), else undefined (no relay joined, or the token exists).
 * Callers pass it to `formatDistribution` so that the hint appears only in that situation.
 */
export function joinedRelayWithoutAdminToken(configDir: string): string | undefined {
  if (readRelayAdminConfig(configDir) !== undefined) {
    return undefined;
  }
  return readRelayConfig(configDir)?.relayUrl;
}

export interface FormattedDistribution {
  /** Goes to the normal output. */
  out: string;
  /** Goes to the error output; empty when everything is stored. */
  err: string;
  failed: boolean;
  /** Technical facts (per-address causes, counts, document ids): the caller sends them to `out.detail` (daily log, shown on stderr with --verbose), never to the screen. */
  detail?: string[];
}

const SEALED_NOTICE =
  'the documents are sealed to each machine (the relay cannot read them). A machine on an older build deletes them unread and counts them as failed verification: run `machine cli update` on every machine, then send what they lost with `machine admin resend` (`machine --help` lists the forms)';

/** What the caller knows about the relay of this machine (formatDistribution cannot read the configuration). */
export interface DistributionRelayState {
  /** The relay this machine joined while it holds no admin token: the offline machines get ONE Fix line naming `machine admin login --relay <it>`. */
  joinedRelayWithoutAdminToken?: string | undefined;
}

/**
 * formatDistribution for a command of the CLI: the relay state of this configuration directory is read here (the hint of a joined relay without admin token), and the technical
 * facts go to `detail` (out.detail: the daily log, stderr with --verbose). The only way a CLI command formats a distribution (a test checks it); the page side has no command log.
 */
export function formatForCli(report: DistributionReport, what: string, retry: string, o: { configDir: string; detail: ((text: string) => void) | undefined; deny?: DenyContext }): FormattedDistribution {
  return sendDetail(formatDistribution(report, what, retry, o.deny, { joinedRelayWithoutAdminToken: joinedRelayWithoutAdminToken(o.configDir) }), o.detail);
}

/** Sends the technical facts of a distribution to `out.detail` (daily log, stderr with --verbose); no sink (the page side has no command log): nothing. Returns `formatted` so a call can wrap it. */
export function sendDetail(formatted: FormattedDistribution, detail: ((text: string) => void) | undefined): FormattedDistribution {
  if (detail !== undefined) {
    for (const line of formatted.detail ?? []) detail(line);
  }
  return formatted;
}

/** The policy being sent holds blocks (deny-list.md): `machine` is the target, named in the hint of a target that may predate the deny list. */
export interface DenyContext {
  denyPolicy: boolean;
  machine: string;
}

/**
 * A document with blocks (body version 4) is refused by a target that predates the deny list, as malformed or naming the field: nothing changes there and its PREVIOUS list stays in force
 * (fail closed on the new document, threat model T-80). The admin cannot know a target's build, so the report says it when the refusal looks like that one (a2).
 */
function predatesDenyList(causes: string[], deny: DenyContext): string {
  if (!deny.denyPolicy || !causes.some((c) => /malformed|unknown field "deny"/.test(c))) {
    return '';
  }
  return `[warn] ${deny.machine} may predate the deny list: run \`machine cli update\` ON ${deny.machine}; the block is NOT in force there until then (its previous list still applies)\n`;
}

type MachineState = 'delivered' | 'handed-over' | 'stored' | 'held' | 'offline' | 'failed';

interface MachineRow {
  name: string;
  state: MachineState;
  /** The text after the name. */
  text: string;
}

// A machine that has several documents has several states: the one that needs the most attention wins.
const RANK: Record<MachineState, number> = { delivered: 0, 'handed-over': 1, stored: 2, held: 3, offline: 4, failed: 5 };

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** `what` names what was decided ("the approval", "the revocation", "the policy"); `retry` is the exact command that finishes the job. */
export function formatDistribution(report: DistributionReport, what: string, retry: string, deny?: DenyContext, relay: DistributionRelayState = {}): FormattedDistribution {
  const failed = report.failures.length > 0;
  const detail: string[] = [];
  const rows = new Map<string, MachineRow>();
  const set = (name: string, state: MachineState, text: string): void => {
    const known = rows.get(name);
    if (known === undefined || RANK[state] > RANK[known.state]) {
      rows.set(name, { name, state, text });
    } else if (known.state === state && state === 'failed' && !known.text.includes(text)) {
      known.text = `${known.text}; ${text}`;
    }
  };

  // Which path every machine was reached by (decision 86): directly, handed over, kept by the relay, offline, or refused.
  const direct = new Map<string, NonNullable<DistributionReport['direct']>>();
  for (const d of report.direct ?? []) direct.set(d.toName, [...(direct.get(d.toName) ?? []), d]);
  for (const [name, entries] of direct) {
    const ms = entries.reduce((sum, e) => sum + e.ms, 0);
    detail.push(`${name}: ${entries.length} document(s) taken directly (${[...new Set(entries.map((e) => e.outcome))].join(' and ')}, ${(ms / 1000).toFixed(1)} s)`);
    if (entries.every((e) => e.handedOver === true)) {
      set(name, 'handed-over', 'handed over: it installs it once its security code is confirmed');
    } else {
      set(name, 'delivered', 'delivered');
    }
  }
  for (const n of report.noticeDirectNames ?? []) set(n, 'delivered', 'delivered');
  for (const f of report.fallbacks ?? []) {
    const reachable = f.code === 'unreachable' || f.code === 'unknown-peer' || f.code === 'no-answer';
    detail.push(`${f.toName}: ${reachable ? 'not reachable directly' : 'not taken directly'} (${oneLine(f.cause)}), ${f.kind} document kept by the relay`);
    set(f.toName, 'stored', reachable ? 'waiting: not reachable, the relay holds it until it returns' : `waiting: stored by the relay, not taken directly: ${oneLine(f.cause)}`);
  }
  for (const n of report.noticeNames ?? []) set(n, 'stored', 'waiting: stored by the relay, it reads it at its next inbox check');
  // Carriers (WP-11, WP-12): the machines that SAID they hold it. A claim: `applied` needs the signed acknowledgement of the target, so the text says "reported by them".
  const heldNames = new Map<string, { by: Set<string>; relay: boolean }>();
  for (const h of report.held ?? []) {
    detail.push(`carriers: ${h.toName}: ${h.kind} document ${h.id} ${h.by.length > 0 ? `held by ${h.by.join(', ')} (carry-stored)` : 'held by this machine only'}${h.refusals.length > 0 ? `; not taken by ${h.refusals.map((r) => `${r.name} (${oneLine(r.cause)})`).join(', ')}` : ''}${h.note !== undefined ? `; ${oneLine(h.note)}` : ''}`);
    if (h.by.length === 0) {
      continue;
    }
    const known = heldNames.get(h.toName) ?? { by: new Set<string>(), relay: false };
    for (const n of h.by) known.by.add(n);
    known.relay ||= (report.fallbacks ?? []).some((f) => f.toUuid === h.toUuid) && !report.failures.some((f) => f.toUuid === h.toUuid);
    heldNames.set(h.toName, known);
  }
  for (const [name, h] of heldNames) set(name, 'held', `held by ${[...h.by, 'this machine'].join(', ')}${h.relay ? ' and the relay' : ''} (reported by them)`);
  for (const o of report.offline ?? []) {
    detail.push(`${o.toName}: ${oneLine(o.cause)}`);
    set(o.toName, 'offline', 'waiting: offline, not told yet');
  }
  for (const f of report.failures) {
    detail.push(`${f.toName}: ${f.kind} document${f.id ? ` ${f.id}` : ''} not stored (${f.toUuid})`);
    set(f.toName, 'failed', `failed: ${oneLine(f.message)}`);
  }

  const ordered = [...rows.values()];
  const width = Math.max(0, ...ordered.map((r) => r.name.length)) + 3;
  const line = (r: MachineRow): string => `  ${r.name.padEnd(width)}${r.text}\n`;

  let out = '';
  if (report.machines === 0 && !failed) {
    out += '[ok] no other peer to inform\n';
  }
  out += ordered.filter((r) => r.state !== 'failed').map(line).join('');
  // Documents the relay stored for machines the report does not name (no direct channel in use): one line with the count.
  if (report.delivered > 0 || report.alreadyThere > 0) {
    const stored = report.fallbacks !== undefined && report.direct !== undefined ? new Set(report.fallbacks.map((f) => f.toUuid)).size : report.machines;
    const unnamed = report.fallbacks !== undefined && report.direct !== undefined ? 0 : Math.max(0, report.machines - ordered.length);
    if (unnamed > 0) {
      out += `  stored by the relay for ${unnamed} machine(s): each installs it at its next inbox check\n`;
    }
    detail.push(`${report.delivered} document(s) stored by the relay for ${stored} machine(s)${report.alreadyThere > 0 ? `, ${report.alreadyThere} already there` : ''}`);
  }
  out += deny === undefined ? '' : predatesDenyList(report.fallbacks?.map((f) => f.cause) ?? [], deny);
  // The admin cannot know the build of a target: what an older one does is kept for --verbose (distribution.md, "Rollout of sealed documents"); a refusal by an older build names it on its row.
  if (report.delivered > 0) {
    detail.push(SEALED_NOTICE);
  }

  // One carrier only: say how to widen it (the admin sees what a loss of that machine would mean).
  for (const [name, h] of heldNames) {
    if (h.by.size === 1 && !h.relay && rows.get(name)?.state === 'held') {
      out += `[warn] ${name} is held by 1 other machine only (${[...h.by][0]}): run \`machine admin resend ${name}\` when another machine is online\n`;
    }
  }
  const offline = ordered.filter((r) => r.state === 'offline').map((r) => r.name);
  if (offline.length > 0) {
    detail.push('no relay inbox is available (no relay is configured, or this machine has no admin relay token: `machine admin login`) and the machines above could not be reached directly, and no other machine took the document, so only this machine keeps a copy (see the "held" lines for the machines another machine holds it for)');
    out += `[warn] ${what} stands; not told yet: ${offline.join(', ')}\n`;
    // One Fix line per command: when something failed it is the one below.
    if (!failed) {
      const back = offline.length === 1 ? 'it is' : 'they are';
      // A relay was joined but this machine has no admin token: the login is the way to have the relay hold the document (still ONE Fix line).
      out += relay.joinedRelayWithoutAdminToken === undefined ? `Fix: when ${back} back online, run \`${retry}\` (safe to run again)\n` : `Fix: run \`machine admin login --relay ${relay.joinedRelayWithoutAdminToken}\` so that the relay can hold it for them, or when ${back} back online run \`${retry}\` (safe to run again)\n`;
    }
  }
  const warned = (report.warnings ?? []).map((w) => `[warn] ${w}\n`).join('');
  // Not every caller prints `err` when nothing failed: a warning rides `out` then, so it is never lost.
  if (!failed) {
    return { out: `${out}${warned}`, err: '', failed: false, detail };
  }

  const hint = deny === undefined ? '' : predatesDenyList(report.failures.map((f) => f.message), deny);
  const lines = ordered.filter((r) => r.state === 'failed').map((r) => line(r).trimEnd());
  if (report.aborted) {
    lines.push('[error] the relay or the admin token cannot be used: the remaining machines were not tried');
  }
  if (hint !== '') {
    lines.push(hint.trimEnd());
  }
  lines.push(`[error] ${what} stands (nothing was undone); not told: ${ordered.filter((r) => r.state === 'failed').map((r) => r.name).join(', ')}`);
  lines.push(`Fix: fix the cause above, then run \`${retry}\` (safe to run again)`);
  return { out, err: `${warned}${lines.join('\n')}\n`, failed: true, detail };
}

/** No relay and the target of a policy could not be dialled (`report.offline`): the policy is signed and recorded, and the warning of `formatDistribution` names the command to run when it is online. */
export function policyOfflineLine(report: DistributionReport, version: number, name: string): string | undefined {
  if (!(report.offline ?? []).some((o) => o.kind === 'policy')) {
    return undefined;
  }
  return `[ok] policy version ${version} is signed and recorded here; "${name}" is offline, so it does not have it yet (the warning above gives the command to run when it is online)\n`;
}
