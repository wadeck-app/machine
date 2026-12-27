import { existsSync } from 'node:fs';
import { isUuid, mayClearWith, verifyDocumentEnvelope, type PolicyBody, type SignedDocument, type SignedNoticeRecipients, getErrorMessage } from '@wadeck-app/machine-core';
import { adminKeyFile, readAdminPin } from './admin.js';
import { readPendingPolicy, readPolicyRecord, recordInstalled } from './policyRecord.js';
import type { ApproveDistributeAnswer } from './approveDistribute.js';
import type { DirectCode, DirectDelivery } from './directDelivery.js';
import { deliveryMachines, type DeliveryMachine } from './deliveryMachines.js';
import { adminRelayAccess, emptyReport, formatDistribution, put, putNoticeDocument, removeRevokedFromRelay, type DeliveryContext, type DistributionFailure, type DistributionReport, type Recipient } from './distribute.js';
import { NotInitializedError } from './errors.js';
import { readMachine } from './identity.js';
import { clearCoveredNotices } from './noticesStore.js';
import type { RelayClient } from './relayClient.js';

// Retry delivery (admin-ui.md, "Result and progress UX"): after an approval, a revocation, a rename or a change of the network aliases made from the page, some documents may not have reached the relay. The page
// signed them in the browser and the daemon already verified them, so the daemon can send them again WITHOUT a passphrase: nothing is signed here.
//
// The documents are kept in the MEMORY of this daemon process only, never on disk: they are sealed (the relay holds the same bytes in an inbox), but a file would outlive
// the process for nothing. A restart, or a run that delivered everything, forgets them; `machine admin resend <uuid>` (it asks the passphrase) is the way out then.

/** One document still to deliver. A list of notice recipients also carries the list itself (what `putNoticeDocument` records). */
export type RetainedItem =
  | { to: Recipient; kind: 'peer' | 'revocation' | 'self-registration' | 'aliases'; document: SignedDocument }
  /** `policy`: the body the sealed document carries (the daemon cannot open it), kept to clear the stored request notices once the target acknowledges it (MACH-147). */
  | { to: Recipient; kind: 'policy'; document: SignedDocument; policy: PolicyBody }
  | { to: Recipient; kind: 'notice-recipients'; document: SignedDocument; noticeList: SignedNoticeRecipients };

export interface RetainedDelivery {
  kind: 'approval' | 'revocation' | 'rename' | 'aliases' | 'notice-recipients' | 'policy';
  subject: Recipient;
  /** Every machine the first run told, in the order of its answer. */
  told: Recipient[];
  /** The command that finishes the job from a terminal (asks the passphrase). */
  retry: string;
  /** Only the documents NOT stored yet: failed, or not attempted after an abort. */
  items: RetainedItem[];
  /** Failures no retry can fix (the page sent no document, a list could not be kept here): they stay in every report, with the CLI command. */
  persistent: DistributionFailure[];
  /** The revoked machine still to remove from the relay (revocation only). */
  removal: Recipient | undefined;
  /** The entries of the machines that were not failed when this entry was kept: a machine delivered earlier stays delivered. */
  settled: DeliveryMachine[];
}

// Key: the config directory and the subject, so two daemons of one process (tests) never share an entry. A newer entry for the subject replaces the older one.
const store = new Map<string, RetainedDelivery>();
const keyOf = (configDir: string, uuid: string): string => `${configDir}\n${uuid}`;

export const retainedDelivery = (configDir: string, uuid: string): RetainedDelivery | undefined => store.get(keyOf(configDir, uuid));

/** What a retained delivery is called in the report ("the rename stands: nothing was undone"). */
const WHAT: Record<RetainedDelivery['kind'], string> = { approval: 'the approval', revocation: 'the revocation', rename: 'the rename', aliases: 'the network aliases', 'notice-recipients': 'the list of notice recipients', policy: 'the policy' };

/** Forgets everything kept (tests). */
export const clearRetainedDeliveries = (): void => store.clear();

/**
 * Keeps the signed policy document of an Allow made from the page for a machine that could not be reached and that no relay holds (#279): Retry delivery sends it when the machine is
 * online. The document is already admin-signed and verified, nothing is signed here, so keeping it widens no right (hard rule 4); it lives in memory only, like every retained document.
 * A newer policy for the same machine replaces the older one; documents already retained for that machine (an approval, ...) are kept and the policy is added to them.
 */
export function keepPolicyForRetry(configDir: string, target: Recipient, document: SignedDocument, policy: PolicyBody, machine: DeliveryMachine, retry: string): void {
  const item: RetainedItem = { to: target, kind: 'policy', document, policy };
  const existing = retainedDelivery(configDir, target.uuid);
  if (existing === undefined) {
    keepForRetry(configDir, { kind: 'policy', subject: target, told: [target], retry, items: [item], persistent: [], removal: undefined, machines: [machine] });
    return;
  }
  keepForRetry(configDir, {
    ...existing,
    items: [...existing.items.filter((i) => !(i.kind === 'policy' && i.to.uuid === target.uuid)), item],
    told: existing.told.some((m) => m.uuid === target.uuid) ? existing.told : [...existing.told, target],
    machines: [...existing.settled.filter((m) => m.uuid !== target.uuid), machine],
  });
}

/**
 * Keeps what is still to deliver for `subject`, or forgets the older entry when nothing is left (everything delivered, or only failures a retry cannot fix).
 * `machines` is the answer of the run: its non-failed entries are what a later retry reports for the machines it does not touch.
 */
export function keepForRetry(
  configDir: string,
  run: Omit<RetainedDelivery, 'settled'> & { machines: DeliveryMachine[] },
): void {
  const key = keyOf(configDir, run.subject.uuid);
  if (run.items.length === 0 && run.removal === undefined) {
    store.delete(key);
    return;
  }
  const { machines, ...entry } = run;
  // An offline machine is not settled: it still has its documents to receive, so its entry is always the one of the latest run.
  store.set(key, { ...entry, settled: machines.filter((m) => m.state !== 'failed' && m.state !== 'offline') });
}

/**
 * A policy the target ACKNOWLEDGED is in force: the stored refused notices it now allows are cleared, but only when it is still the latest policy recorded here (`mayClearWith`).
 * ONE function for the direct acknowledgement (`retryDelivery`) and the signed acknowledgement that reaches a carrier (carryRuntime.ts). Returns the warnings (never throws).
 */
export function clearNoticesAfterPolicyAck(configDir: string, target: Recipient, policy: PolicyBody, adminPublicKey: string, now: number): string[] {
  const warnings: string[] = [];
  let recorded: PolicyBody | undefined;
  try {
    // The latest policy SIGNED here: the pending one, else the cache.
    recorded = (readPendingPolicy(configDir, target.uuid, adminPublicKey) ?? readPolicyRecord(configDir, target.uuid, adminPublicKey))?.body;
  } catch (e) {
    return [`the stored request notices of "${target.name}" were not cleaned after the policy (${(e as Error).message})`];
  }
  const may = mayClearWith(policy, recorded);
  if (!may.ok) {
    return [may.reason];
  }
  // The retained document is the pending file of this machine (same version): acknowledged, it becomes the cache.
  const pending = readPendingPolicy(configDir, target.uuid, adminPublicKey);
  if (pending !== undefined && pending.body.version === policy.version) {
    recordInstalled(configDir, pending);
  }
  const cleared = clearCoveredNotices(configDir, policy, now);
  if (!cleared.ok) {
    warnings.push(`${cleared.message}; dismiss them on the Requests page or delete notices.json`);
  }
  return warnings;
}

/** The target ANSWERED and said no (or could not read the document): the relay inbox holds a copy, but the machine will not install it until it is fixed or updated. */
const REFUSAL_CODES = new Set<DirectCode>(['refused', 'peer-too-old', 'unexpected-answer']);

/**
 * Sends one retained document and tells whether it was stored (a failure was added to the report), whether the target refused it directly (`refused`: it stays kept, so the
 * same document can go straight to the machine once it is updated) and whether the rest may be attempted. Keep the item when `!stored || refused`.
 */
export async function deliverItem(sender: DeliveryContext, report: DistributionReport, item: RetainedItem): Promise<{ go: boolean; stored: boolean; refused: boolean }> {
  const before = report.failures.length;
  const offlineBefore = report.offline?.length ?? 0;
  const fallbacksBefore = report.fallbacks?.length ?? 0;
  const go =
    item.kind === 'notice-recipients'
      ? await putNoticeDocument(sender, report, item.to, item.noticeList, () => item.document)
      : await put(sender, report, item.to, item.kind, () => item.document, item.kind === 'policy' ? { kind: 'policy', policy: item.policy } : undefined);
  const refused = (report.fallbacks ?? []).slice(fallbacksBefore).some((f) => REFUSAL_CODES.has(f.code));
  return { go, stored: report.failures.length === before && (report.offline?.length ?? 0) === offlineBefore, refused };
}

/**
 * `stillOffline` (present only when not empty): the machines this retry could not reach either. Nothing was delivered to them, they stay waiting for the next retry; their entry in
 * `machines` says "still offline" and `text.out` names them, so the page does not show the answer of a first run again.
 */
export type RetryDeliveryAnswer = ApproveDistributeAnswer extends infer A ? (A extends { ok: true } ? A & { stillOffline?: Recipient[] } : A) : never;
const fail = (reason: string, message: string): RetryDeliveryAnswer => ({ ok: false, reason, message });

const BAD_PAYLOAD = 'expected exactly {"uuid": "<uuid of the machine the approval, the revocation or the rename was about, or of the network aliases>"}, nothing else: reload the page and try again';

/**
 * Delivers again the documents kept after a run of `approveDistribute`, `revokeApply`, `renameApply`, `aliasesApply` or `noticeRecipientsApply` that did not store them all. Payload: exactly `{ uuid }`. Every kept document is
 * verified again (pinned admin key, addressee, expiry at `now`) before it is sent; nothing is signed and no passphrase is involved, so no right is widened (hard rule 4).
 */
export async function retryDelivery(
  configDir: string,
  payload: unknown,
  now: number,
  options: { client?: RelayClient; /** Tries the peer channel before the inbox (decision 86). Absent: the inbox only. */ direct?: DirectDelivery } = {},
): Promise<RetryDeliveryAnswer> {
  const p = typeof payload === 'object' && payload !== null && !Array.isArray(payload) ? (payload as Record<string, unknown>) : undefined;
  const uuid = p?.['uuid'];
  if (p === undefined || Object.keys(p).some((k) => k !== 'uuid') || typeof uuid !== 'string' || !isUuid(uuid)) {
    return fail('bad-payload', BAD_PAYLOAD);
  }

  if (!existsSync(adminKeyFile(configDir))) {
    return fail('no-admin-key', `this machine has no admin key (${adminKeyFile(configDir)} does not exist): the documents can only be delivered by the machine that holds the admin key (\`machine admin init\` creates the key). Nothing was delivered`);
  }
  const cliRetry = `machine admin resend ${uuid}`;
  const entry = retainedDelivery(configDir, uuid);
  if (entry === undefined) {
    return fail(
      'nothing-retained',
      `this machine keeps no documents to send again for ${uuid}: the daemon keeps them only in memory, they are lost when the daemon restarts and after a run that delivered everything. Run \`${cliRetry}\` in a terminal (it asks the admin passphrase)`,
    );
  }

  let self: { uuid: string; name: string };
  try {
    self = readMachine(configDir);
  } catch (e) {
    if (e instanceof NotInitializedError) {
      return fail('not-initialized', `${getErrorMessage(e)}. Nothing was delivered`);
    }
    throw e;
  }
  // No admin relay token: the kept documents go straight to the machines that can be dialled (relay-free.md section 10).
  const access = adminRelayAccess(configDir, options.client);

  // The same checks as the first run, again: an expired document is refused here, never sent.
  const pin = readAdminPin(configDir);
  for (const item of entry.items) {
    const checked = verifyDocumentEnvelope(item.document, { adminPublicKey: pin.adminPublicKey, selfUuid: item.to.uuid, now });
    if (!checked.ok) {
      // It can never become valid again: forget it, so the page stops offering a retry that cannot work.
      store.delete(keyOf(configDir, uuid));
      return fail('bad-document', `a kept document for "${item.to.name}" is refused (${checked.reason}): ${checked.message}. Nothing was delivered; run \`${entry.retry}\` in a terminal (it signs fresh documents and asks the admin passphrase)`);
    }
  }

  const sender: DeliveryContext = { client: access.client, adminUuid: self.uuid, now: () => now, configDir, ...(options.direct === undefined ? {} : { direct: options.direct }) };
  const report = emptyReport();
  report.machines = new Set(entry.items.map((i) => i.to.uuid)).size;
  let go = true;
  const remaining: RetainedItem[] = [];
  for (const item of entry.items) {
    if (!go) {
      remaining.push(item);
      continue;
    }
    const sent = await deliverItem(sender, report, item);
    go = sent.go;
    if (!sent.stored || sent.refused) {
      remaining.push(item);
    }
  }
  // A retained policy that the target ACKNOWLEDGED over the direct channel (not handed over: that one installs after a security code) is in force: the stored refused notices it
  // now allows are cleared, but only when it is still the latest policy recorded here (`mayClearWith`). The inbox gives no acknowledgement, so it clears nothing.
  const noticeWarnings: string[] = [];
  for (const item of entry.items) {
    if (item.kind !== 'policy' || !(report.direct ?? []).some((d) => d.kind === 'policy' && d.toUuid === item.to.uuid && d.handedOver !== true)) {
      continue;
    }
    noticeWarnings.push(...clearNoticesAfterPolicyAck(configDir, item.to, item.policy, pin.adminPublicKey, now));
  }
  // The removal of the revoked machine follows the documents, as in the first run: only when the relay is usable.
  let removal: Recipient | undefined;
  if (entry.removal !== undefined) {
    if (go) {
      await removeRevokedFromRelay(access.client, report, entry.removal.uuid, entry.removal.name);
      if (report.failures.some((f) => f.toUuid === entry.removal?.uuid && f.kind === 'machine')) {
        removal = entry.removal;
      }
    } else {
      removal = entry.removal;
    }
  }
  // What no retry can fix stays in the report, so a success of the rest is never read as "all told".
  report.failures.push(...entry.persistent);

  const text = formatDistribution(report, WHAT[entry.kind], entry.retry);
  // Merge with the first run: a machine this retry touched (something left to send, or a failure that stays) takes the entry of THIS report; every other machine keeps
  // the entry it had when it was not failed (it was delivered or in the inbox then, and nothing was sent to it since).
  const touched = new Set([...entry.items.map((i) => i.to.uuid), ...entry.persistent.map((f) => f.toUuid)]);
  const fresh = deliveryMachines(report, entry.told.filter((m) => touched.has(m.uuid)), entry.retry);
  const machines = entry.told.map(
    (m): DeliveryMachine =>
      fresh.find((f) => f.uuid === m.uuid) ??
      entry.settled.find((s) => s.uuid === m.uuid) ??
      // Unreachable by construction (a failed machine always has a document left or a failure that stays): never claim a success we cannot prove.
      { uuid: m.uuid, name: m.name, state: 'failed', code: 'not-stored', reason: 'documents not stored', next: `run \`${entry.retry}\`` },
  );
  if (entry.kind === 'revocation' && removal !== undefined) {
    machines.push({ uuid: removal.uuid, name: removal.name, state: 'failed', code: 'not-stored', reason: 'not removed from the relay', next: `run \`${entry.retry}\`` });
  }

  // A retry only runs after a first run: a machine that is offline now was offline then too.
  const still = machines.filter((m) => m.state === 'offline');
  const marked = machines.map((m): DeliveryMachine => (m.state === 'offline' ? { ...m, reason: 'still offline: signed and recorded here, not delivered yet' } : m));
  const stillOffline = still.map((m) => ({ uuid: m.uuid, name: m.name }));
  const outBase = stillOffline.length === 0 ? text.out : `[warn] still offline: ${stillOffline.map((m) => m.name).join(', ')}: nothing was delivered to ${stillOffline.length === 1 ? 'it' : 'them'} by this retry. Press Retry delivery or run \`${entry.retry}\` once ${stillOffline.length === 1 ? 'it is' : 'they are'} online\n${text.out}`;
  const out = `${outBase}${noticeWarnings.map((w) => `[warn] ${w}\n`).join('')}`;

  keepForRetry(configDir, { ...entry, items: remaining, removal, machines });
  return { ok: true, subject: entry.subject, failed: text.failed, report, text: { out, err: text.err }, machines: marked, retry: entry.retry, ...(stillOffline.length === 0 ? {} : { stillOffline }) };
}
