import { POLICY_OP_ALLOW_VERSION, StoreError, policyChangedEvent, policyOpEvents, type MachineEvent, type MachineEventSink, adminKeyCopyShortCode, canonicalize, isRevoked, openPairSecret, verifyInboxDocument, type Json, type StoreCaps, type VerifiedDocument, getErrorMessage } from '@wadeck-app/machine-core';
import { DEFERRED_REASONS, DeferredError, type DeferredReason } from './deferredError.js';
import { admitOpToStore, nodeStoreCtx, withSleepBudget, type StoreCtx } from './policyStore.js';
import { adminKeyFile, readAdminPin } from './admin.js';
import { addPendingCopy, keyFileState, readPendingStore } from './adminKeyPending.js';
import type { MachineIdentity } from './identity.js';
import { currentPolicyLayers, importPeer, installPolicy, installRevocation, loadNetwork } from './network.js';
import { baseHolds, composeCheck, writeAdmitCtx } from './policyWrites.js';
import { admitWriteOp, type WriteOpAdmission } from './writeAdmit.js';
import { installAliases } from './aliasesStore.js';
import { installNoticeRecipients } from './noticeRecipientsStore.js';
import { installMessageRights, readMessageRights } from './messageRightsStore.js';
import { installSelfRegistration } from './selfRegistration.js';

// The ONE place where a document of the admin is verified and applied on the machine it is addressed to (distribution.md). The relay inbox
// (inboxLoop.ts) and the direct `deliver-document` frame (peerService.ts, decision 86) both call it: the same checks in the same order (pinned admin
// key signature, sealed to me, kind, id, serial and compare-and-set rules of the installers, expiry), so a document is never accepted by one path
// and refused by the other. It decides nothing about WHERE the document came from and never trusts it: the caller maps the result to what is
// right for its channel (acknowledge and delete in the inbox, answer an ack or a refusal on the peer channel).

/** Printable ASCII only and bounded: text that came from a document never reaches a log, the audit log or a peer raw. */
export const safe = (text: string, max = 300): string => text.replace(/[^\x20-\x7e]/g, '?').slice(0, max);

/** Failures of the installation validators that are verdicts on the document (permanent), as opposed to trouble of this machine. */
const REFUSAL = /^(this machine does not trust that registration|registration refused \(|the bundle's pair secret is invalid|policy refused \(|notice-recipients list refused \(|aliases list refused \(|message-rights manifest refused \(|revocation refused \(|admin key copy refused \()/;

export type ApplyResult =
  /** The document is applied now, or it changed nothing because that very content was already in force. */
  | { status: 'installed' | 'already-installed'; kind: string; id: string }
  /** No admin key is pinned on this machine: nothing can be verified. */
  | { status: 'not-enrolled' }
  /** The pinned admin key itself is unusable: every document is kept, none is judged. */
  | { status: 'blocked'; reason: 'invalid-admin-key'; message: string }
  /** Not a document of the admin (junk, a forgery, another id than announced): nothing is said about it beyond the reason. */
  | { status: 'unverified'; reason: string; kind: string; id: string | undefined }
  /** Valid, but it cannot be applied NOW for a cause that may pass (the clock, a full or damaged store): kept, looked at again, with the typed reason and the fix in the message. */
  | { status: 'deferred'; reason: DeferredReason; kind: string; id: string; message: string }
  /** A policy whose predecessor is not installed here yet. */
  | { status: 'waiting'; reason: 'waiting-predecessor'; kind: string; id: string; message: string; version: number; baseVersion: number }
  /** The sealed pair secret does not open with this identity key: nothing is installed, and the document must not vanish quietly. */
  | { status: 'unopenable'; kind: string; id: string; message: string }
  /** A verified document of the admin that this machine refuses for good. */
  | { status: 'refused'; reason: string; kind: string; id: string; message: string }
  /** Trouble of this machine (disk, unreadable files): neither a verdict on the document nor a success. */
  | { status: 'error'; kind: string; id: string; message: string };

export interface DocumentApplierOptions {
  configDir: string;
  self: MachineIdentity;
  /** Epoch seconds. */
  now: () => number;
  /** Called after a document changed what this machine trusts or may run (a new peer, a policy, a revocation): the daemon drops its network cache. */
  onInstalled?: () => void;
  /** Called after a revocation list was installed (the daemon closes the open sessions of revoked peers). */
  onRevocationInstalled?: () => void;
  log?: (line: string) => void;
  /** Writes one line of the audit log (the caller adds the date). Only for the lines that mean something beyond "document accepted": ids and results, never a secret. */
  audit?: (entry: Record<string, Json>) => void;
  /** Longest total wait for a busy policy store before a document is deferred `store-busy` (default 250 ms: the daemon never stalls on it). */
  storeWaitMs?: number;
  /** Tests: the store context of an op admission (a fake file system), and lower caps of the retained ops. */
  storeContext?: (configDir: string, now: number) => StoreCtx;
  storeCaps?: StoreCaps;
  /** Told AFTER a policy or an op is saved here (MACH-289): never before, never for a replay. A failure of the sink never fails the document. */
  events?: MachineEventSink;
}

export const STORE_WAIT_MS = 250;

export type DocumentApplier = (document: unknown, expectedId?: string) => ApplyResult;

function describeKind(document: unknown): string {
  const kind = (document as { body?: { kind?: unknown } } | null)?.body?.kind;
  return typeof kind === 'string' ? safe(kind, 20) : 'unknown';
}

export function createDocumentApplier(o: DocumentApplierOptions): DocumentApplier {
  const selfUuid = o.self.uuid;

  const emit = (events: readonly MachineEvent[]): void => {
    for (const event of events) {
      try {
        o.events?.emit(event);
      } catch (e) {
        o.log?.(`[warn] the event ${event.name} was not published (${(e as Error).message}); the document is applied`);
      }
    }
  };

  const install = (verified: Exclude<VerifiedDocument, { kind: 'policy-op' }>, networkPolicy: unknown): { reason?: string } => {
    const now = o.now();
    if (verified.kind === 'peer') {
      const pairSecret = openPairSecret(verified, o.self.identity.privateKeyPkcs8);
      importPeer(o.configDir, { registration: verified.signedRegistration, pairSecret }, { now });
      o.onInstalled?.();
      return {};
    }
    if (verified.kind === 'policy') {
      try {
        installPolicy(o.configDir, verified.policy, { now, storeWaitMs: o.storeWaitMs ?? STORE_WAIT_MS });
      } catch (e) {
        // The same policy again (a second document carrying what is already in force) is not an alarm.
        const sameAsInForce = networkPolicy !== undefined && canonicalize(networkPolicy as Json) === canonicalize(verified.policy.body as unknown as Json);
        if (sameAsInForce && /policy refused \((stale-base|rollback)\)/.test((e as Error).message)) {
          return { reason: 'already-installed' };
        }
        throw e;
      }
      emit([policyChangedEvent({ machine: selfUuid, id: verified.body.id, at: now }, verified.policy.body.version)]);
      o.onInstalled?.();
      return {};
    }
    if (verified.kind === 'notice-recipients') {
      // Information only (request-notices.md): the list decides who receives notices, never a right. The replace-newer rule keeps an older list out.
      const installed = installNoticeRecipients(o.configDir, verified.noticeRecipients, readAdminPin(o.configDir).adminPublicKey);
      return installed.changed ? {} : { reason: 'already-installed' };
    }
    if (verified.kind === 'aliases') {
      // Labels only (decision 116): they change what a reference means here, never a right. The replace-newer rule keeps an older list out.
      const installed = installAliases(o.configDir, verified.aliases, readAdminPin(o.configDir).adminPublicKey);
      return installed.changed ? {} : { reason: 'already-installed' };
    }
    if (verified.kind === 'message-rights') {
      // Who may send which topic to whom (hard rules 3 and 4): the pinned admin signature is checked first by the installer, then the replace-newer rule. An older or
      // equal serial with other content is a replay: refused loudly, never reported as a success. The audit line names the serial and counts only, never a machine or a topic.
      const adminPublicKey = readAdminPin(o.configDir).adminPublicKey;
      const incoming = verified.messageRights;
      const installed = installMessageRights(o.configDir, incoming, adminPublicKey);
      if (installed.changed) {
        o.audit?.({ event: 'message-rights-installed', id: verified.body.id, serial: incoming.body.serial, entries: incoming.body.rights.length });
        return {};
      }
      if (installed.reason === 'already-installed') {
        return { reason: 'already-installed' };
      }
      const heldSerial = readMessageRights(o.configDir, adminPublicKey)?.body.serial;
      throw new Error(
        `message-rights manifest refused (not-newer): serial ${incoming.body.serial} does not replace the held serial ${String(heldSerial)}: only a higher serial replaces it, so an older or replayed manifest is never installed. If this one is the intended manifest, run \`machine admin message-rights allow <topic> <origin> <receiver>\` (or \`set --file\`) on the admin machine to sign a newer one`,
      );
    }
    if (verified.kind === 'self-registration') {
      // The admin renamed THIS machine (decision 114): only its name changes, never its key or uuid.
      const installed = installSelfRegistration(o.configDir, o.self, verified.signedRegistration, { now });
      if (installed.changed) {
        o.onInstalled?.();
      }
      return installed.changed ? {} : { reason: 'already-installed' };
    }
    if (verified.kind === 'admin-key-copy') {
      // An encrypted copy of the admin key (decision 177): kept PENDING, never applied. Only `machine admin key accept` (a human) writes the key file.
      const { file, adminKeyId, from } = verified.copy.body;
      const held = keyFileState(o.configDir, file);
      if (held.state === 'same') {
        return { reason: 'already-installed' };
      }
      if (held.state !== 'absent') {
        throw new Error(
          `admin key copy refused (file-exists): this machine already holds an encrypted admin key file${held.reason !== undefined ? ` that ${held.reason}` : ' with other bytes than this copy'}; it was KEPT and the copy was not stored. A copy never overwrites: move it away (${adminKeyFile(o.configDir)}) if you want this one, then ask the sender to send it again (machine admin share-key --to <this machine> --resend)`,
        );
      }
      const id = verified.body.id;
      // The line first: a copy that is pending always has its line, and a retry after a failed write adds a second one rather than none.
      if (readPendingStore(o.configDir).pending.every((p) => p.id !== id)) {
        o.audit?.({ event: 'admin-key-copy-received', id, from, adminKeyId });
      }
      const added = addPendingCopy(o.configDir, { id, from, adminKeyId, receivedAt: now, file }, now);
      if (added === 'added') {
        o.log?.(`[warn] an encrypted admin key copy is waiting on this machine (code ${adminKeyCopyShortCode(id)}): run machine admin key accept ${adminKeyCopyShortCode(id)}, or machine admin key reject ${adminKeyCopyShortCode(id)}`);
      }
      return added === 'added' ? {} : { reason: 'already-installed' };
    }
    if (verified.revocation.body.entries.some((entry) => entry.uuid === selfUuid)) {
      o.log?.('inbox: THIS machine is on the revocation list of the admin: its peers no longer trust it');
    }
    const installed = installRevocation(o.configDir, verified.revocation, { now });
    if (installed.changed) {
      o.onRevocationInstalled?.();
      o.onInstalled?.();
    }
    return installed.changed ? {} : { reason: 'already-installed' };
  };

  /** What a thrown error means for the document: a state cured elsewhere is DEFERRED (typed), anything else is trouble of this machine. */
  const fromThrown = (e: unknown, kind: string, id: string): ApplyResult | undefined => {
    if (e instanceof DeferredError) {
      return { status: 'deferred', reason: e.reason, kind, id, message: getErrorMessage(e) };
    }
    if (e instanceof StoreError && (e.code === 'store-busy' || e.code === 'store-unsupported')) {
      return { status: 'deferred', reason: e.code, kind, id, message: getErrorMessage(e) };
    }
    return undefined;
  };

  /**
   * A format 2 op (allow writes, MACH-239): admitted through the convergent fold into the per-key write store (writeAdmit.ts), never through the restriction
   * store. The layers it will be composed with are read first, so that a state that cannot be composed (deny list over its cap) is deferred and writes nothing.
   */
  const admitWrites = (verified: Extract<VerifiedDocument, { kind: 'policy-op' }>, kind: string, id: string): ApplyResult => {
    const now = o.now();
    let admission: WriteOpAdmission;
    try {
      const { layers, who, mode, problems } = currentPolicyLayers(o.configDir, now);
      const base = writeAdmitCtx(o.configDir, who);
      // A refusing base layer is not a reason to lose the op: it is deferred by the store line below or admitted; the loader says what is wrong with the base.
      for (const p of problems.filter((x) => x.startsWith('[fail]'))) o.log?.(p);
      admission = admitWriteOp(
        {
          ...base,
          env: withSleepBudget(base.env, o.storeWaitMs ?? STORE_WAIT_MS),
          mode,
          baseHolds: (key) => baseHolds(layers.base, key),
          check: composeCheck(layers, who),
        },
        verified.op,
      );
    } catch (e) {
      return fromThrown(e, kind, id) ?? { status: 'error', kind, id, message: (e as Error).message };
    }
    for (const w of admission.warnings) o.log?.(w.startsWith('[warn]') ? w : `[warn] ${w}`);
    if (admission.status === 'admitted') {
      const lost = admission.items.filter((i) => i.outcome !== 'won').length;
      // Ids and counts only: never the command text.
      o.audit?.({ event: 'policy-op-admitted', id, gen: admission.gen ?? 0, items: admission.items.length, writes: true, shadowed: lost });
      // Only the items that won changed something here; one that lost to a later write did not.
      emit(policyOpEvents({ machine: selfUuid, id, at: now }, verified.op.body.items, new Set(admission.items.filter((i) => i.outcome === 'won').map((i) => i.index))));
      o.onInstalled?.();
      return { status: 'installed', kind, id };
    }
    if (admission.status === 'duplicate') {
      return { status: 'already-installed', kind, id };
    }
    if (admission.status === 'refused') {
      return { status: 'refused', reason: admission.reason, kind, id, message: admission.message };
    }
    return { status: 'deferred', reason: admission.reason, kind, id, message: admission.message };
  };

  /** One restriction op: verified by the envelope, admitted through the generation store (single writer rule, spec 2.7, 2.9). Acknowledged only after the read-back of the commit. */
  const admit = (verified: Extract<VerifiedDocument, { kind: 'policy-op' }>, kind: string, id: string): ApplyResult => {
    if (verified.op.body.v === POLICY_OP_ALLOW_VERSION) {
      return admitWrites(verified, kind, id);
    }
    const now = o.now();
    let admission: ReturnType<typeof admitOpToStore>;
    try {
      const base = o.storeContext?.(o.configDir, now) ?? nodeStoreCtx(o.configDir, now, { targetUuid: selfUuid, adminPublicKey: readAdminPin(o.configDir).adminPublicKey });
      admission = admitOpToStore({ ...base, env: withSleepBudget(base.env, o.storeWaitMs ?? STORE_WAIT_MS), ...(o.storeCaps === undefined ? {} : { caps: o.storeCaps }) }, verified.op);
    } catch (e) {
      return fromThrown(e, kind, id) ?? { status: 'error', kind, id, message: (e as Error).message };
    }
    for (const w of admission.warnings) o.log?.(w.startsWith('[warn]') ? w : `[warn] ${w}`);
    if (admission.status === 'admitted') {
      // Ids and counts only: never the command text.
      o.audit?.({ event: 'policy-op-admitted', id: verified.op.body.id, gen: admission.gen ?? 0, entered: admission.entered, items: verified.op.body.items.length });
      emit(policyOpEvents({ machine: selfUuid, id, at: now }, verified.op.body.items));
      o.onInstalled?.();
      return { status: 'installed', kind, id };
    }
    if (admission.status === 'duplicate' || admission.status === 'covered') {
      return { status: 'already-installed', kind, id };
    }
    const reason = admission.reason ?? 'unknown';
    if (admission.status === 'refused') {
      return { status: 'refused', reason, kind, id, message: admission.message };
    }
    if ((DEFERRED_REASONS as readonly string[]).includes(reason)) {
      return { status: 'deferred', reason: reason as DeferredReason, kind, id, message: admission.message };
    }
    return { status: 'error', kind, id, message: `restriction held for an unknown reason (${reason}): ${admission.message}` };
  };

  return (document, expectedId) => {
    const kind = describeKind(document);
    const claimed = (document as { body?: { id?: unknown } } | null)?.body?.id;
    const claimedId = expectedId ?? (typeof claimed === 'string' ? safe(claimed, 40) : undefined);
    const network = loadNetwork(o.configDir, o.now());
    if (!network.enrolled) {
      return { status: 'not-enrolled' };
    }
    const verified = verifyInboxDocument(document, {
      adminPublicKey: readAdminPin(o.configDir).adminPublicKey,
      selfUuid,
      now: o.now(),
      isRevoked: (uuid, serial) => isRevoked(network.revocations, uuid, serial),
      // Every document is sealed to this machine (decision 78). A clear (version 1) document, or one that does not open with this key, is refused
      // like any verdict on a document of the admin: never installed.
      identityPrivateKeyPkcs8: o.self.identity.privateKeyPkcs8,
    });
    if (!verified.ok) {
      if (verified.reason === 'invalid-admin-key') {
        return { status: 'blocked', reason: 'invalid-admin-key', message: verified.message };
      }
      if (!verified.signed) {
        return { status: 'unverified', reason: verified.reason, kind, id: claimedId };
      }
      const id = claimedId ?? 'unknown';
      if (verified.reason === 'not-yet-valid') {
        return { status: 'deferred', reason: 'not-yet-valid', kind, id, message: verified.message };
      }
      return { status: 'refused', reason: verified.reason, kind, id, message: verified.message };
    }
    if (expectedId !== undefined && verified.body.id !== expectedId) {
      return { status: 'unverified', reason: 'id-mismatch', kind, id: expectedId };
    }
    const id = verified.body.id;
    if (verified.kind === 'policy-op') {
      return admit(verified, kind, id);
    }
    let outcome: { reason?: string };
    try {
      outcome = install(verified, network.policy);
    } catch (e) {
      const typed = fromThrown(e, kind, id);
      if (typed !== undefined) {
        return typed;
      }
      const message = (e as Error).message;
      if (/not-yet-valid/.test(message)) {
        return { status: 'deferred', reason: 'not-yet-valid', kind, id, message };
      }
      if (/^cannot open the sealed pair secret/.test(message)) {
        return { status: 'unopenable', kind, id, message };
      }
      // A reset policy is never "waiting": its base is compared with the reset base of the damaged store, which no predecessor can supply (2.3).
      if (verified.kind === 'policy' && typeof (verified.policy.body as { resets?: unknown }).resets !== 'string' && /policy refused \(stale-base\)/.test(message) && verified.policy.body.baseVersion > (network.policy?.version ?? 0)) {
        return {
          status: 'waiting',
          reason: 'waiting-predecessor',
          kind,
          id,
          message: `policy version ${verified.policy.body.version} is waiting: version ${verified.policy.body.baseVersion} is not installed here yet`,
          version: verified.policy.body.version,
          baseVersion: verified.policy.body.baseVersion,
        };
      }
      if (REFUSAL.test(message)) {
        return { status: 'refused', reason: 'install-refused', kind, id, message };
      }
      return { status: 'error', kind, id, message };
    }
    return { status: outcome.reason === 'already-installed' ? 'already-installed' : 'installed', kind, id };
  };
}
