import { join } from 'node:path';
import { withFileLock } from './fsutil.js';
import { FileAuditLog } from './stores.js';
import { dismissStoredNotices } from './noticesStore.js';
import { type AdminAction, displayInput, getErrorMessage, type HoldTable, isRecord, isUuid, type Json, type MachineEntry, type PolicyMode, type Resolution, resolveMachineRef } from '@wadeck-app/machine-core';
import { NotInitializedError } from './errors.js';
import { readMachine, type MachineIdentity } from './identity.js';
import { loadNetwork, readRevocationSeen, reenrolledMachines, revocationState, revokedMachines, type ReenrolledMachine, type RevokedMachine } from './network.js';
import { networkAliasMap } from './aliasesStore.js';
import { noticeHolders, type NoticeHoldersAnswer } from './adminNotifyTo.js';
import { requestsAnswer, type RequestsAnswer } from './requestsView.js';
import { directDeliveryFor } from './directDelivery.js';
import { directFor } from './adminApprove.js';
import { holdProgressCommand, type HoldProgressAnswer } from './holdProgress.js';
import { answerOf, reachabilityOnce, type ReachabilityAnswer } from './reachabilityWiring.js';
import type { ReachabilityProbe } from './reachabilityProbe.js';
import { approveContext, importCandidate, type ImportCandidateAnswer } from './candidateImport.js';
import { approveDistribute, type ApproveDistributeAnswer } from './approveDistribute.js';
import { retryDelivery, type RetryDeliveryAnswer } from './deliveryRetry.js';
import { revokeApply, revokeContext, type RevokeApplyAnswer } from './revokeFromPage.js';
import { renameApply, renameContext, type RenameApplyAnswer } from './renameFromPage.js';
import { aliasesApply, aliasesContext, type AliasesApplyAnswer } from './aliasesFromPage.js';
import { noticeRecipientsApply, noticeRecipientsContext, type NoticeRecipientsApplyAnswer } from './noticeRecipientsFromPage.js';
import { adminIdentity, adminKeyText, allowContext, submitPolicy, type SubmitAnswer } from './policyWeb.js';
import { denyRemoteCommand, type DenyOnPeerResult } from './denyRemote.js';
import { allowSetLocalCommand, type LocalSetsAnswer } from './allowSetLocal.js';
import { allowSetResolveRemoteCommand, type ResolveOnPeerResult } from './allowSetResolveSend.js';
import type { Activity, RestartRequest } from './restartGate.js';
import type { WakeIo } from './cliTypes.js';
import { wakePeerCommand, type WakePeerAnswer } from './wakeViaDaemon.js';
import { remoteRequestsCommand, remoteRequestsKeptCommand, remoteRequestsPeekCommand, type KeptRequestsAnswer, type RemoteRequestsAnswer } from './requestsViaDaemon.js';
import { policyReadCommand, type PolicyReadPageAnswer } from './policyReadViaDaemon.js';
import { allowedAnswer, type AllowedAnswer } from './allowedAnswer.js';
import { createAdminLoginService, type AdminLoginAnswer } from './adminLoginFromPage.js';
import { createAdminFailureRecorder, type RecordAnswer } from './adminFailureAudit.js';
import { createKeyCopyAuditor, type KeyCopyAuditAnswer } from './adminKeyCopyAudit.js';
import { createPolicyAuditor, type PolicyAuditAnswer } from './adminPolicyAudit.js';
import type { DiscoveryService, DiscoveryServiceStatus } from './discoveryService.js';
import type { IntroductionCandidacy, IntroductionDecideAnswer, IntroductionDeliverAnswer, IntroductionDecision, IntroductionOpenAnswer, IntroductionService, IntroductionStatusAnswer } from './introductionService.js';
import { activityFromPayload, type ActivityAnswer } from './activityView.js'; // run-log

// The daemon commands. Each is a plain function of the config directory, so the CLI runs the very same code in-process
// when no daemon is running and the tests need no network. No answer ever carries a secret.

export interface NotInitialized {
  initialized: false;
  message: string;
}

export interface StatusAnswer {
  initialized: true;
  uuid: string;
  name: string;
  version: string;
  enrolled: boolean;
  peers: number;
  /** Version of the policy in force on this machine; absent when there is none (everything is refused). */
  policyVersion?: number;
  /** Who manages the allow list of this machine: the admin (default) or this machine itself (`machine policy local enable`). */
  policyMode: PolicyMode;
  /** Mode local: the id of the pinned local policy key. */
  localPolicyKeyId?: string;
  /** Version (issuedAt of the newest admin-signed list) of the revocations held here; 0 when none. Present when enrolled. */
  revocationVersion?: number;
  /** Peers whose revocations, announced (digest) at their last handshake, differ from ours: they may still trust a revoked machine until they meet a peer that has the lists. The version is informational. */
  peersBehind?: Array<{ uuid: string; name: string; revocationVersionSeen: number; /** Epoch seconds of that handshake. */ seenAt: number }>;
  /** Machines revoked on this machine (not trusted any more), with the uuid and when the revocation was installed here. Absent when there is none. */
  revoked?: RevokedMachine[];
  /** Machines revoked earlier and approved again (their registration is newer than the revocation): trusted, listed for information. Absent when there is none. */
  reenrolled?: ReenrolledMachine[];
  /** What was left out of the network and why (invalid registration, tampered policy, ...). */
  problems: string[];
  configDir: string;
  note?: string;
}

export interface ListAnswer {
  initialized: true;
  /** `aliases`: the network aliases (admin-signed, decision 116) that point to the machine; every alias is a network alias. */
  self: MachineEntry & { aliases: string[] };
  /** revocationVersionSeen: the revocation version the peer announced at its last handshake (absent: never seen), revocationSeenAt: when (epoch seconds). */
  peers: Array<MachineEntry & { aliases: string[]; revocationVersionSeen?: number; revocationSeenAt?: number }>;
  /** Why the revocation versions are missing (unreadable state file). */
  revocationWarning?: string;
  enrolled: boolean;
  /** The policy mode of THIS machine; the mode of a peer is not published (it is not in its registration nor in its address record), so it is not known here. */
  policyMode: PolicyMode;
  note?: string;
}

/** The answer of the daemon command `dismissNotice` (decision 100). */
export type DismissAnswer = { ok: true; removed: number } | { ok: false; reason: 'unknown' | 'live' | 'none'; message: string };
export type DenyAnswer ={ ok: true; id: string; peer: string; shell: string; command: string } | { ok: false; reason: 'unknown' | 'ambiguous' | 'too-short' | 'bad-reason' | 'no-daemon'; message: string };
export type ResolveAnswer = Resolution & { name?: string } | NotInitialized;

const NOT_ENROLLED_NOTE = 'not enrolled: no admin key is pinned on this machine; pin the admin key (`machine admin pin <admin.json>`) and import peers (`machine peer import <bundle.json>`)';

function selfOf(configDir: string): MachineIdentity | NotInitialized {
  try {
    return readMachine(configDir);
  } catch (e) {
    if (e instanceof NotInitializedError) {
      return { initialized: false, message: getErrorMessage(e) };
    }
    throw e;
  }
}

function payloadOf(payload: unknown): Record<string, unknown> {
  return isRecord(payload) ? payload : {};
}

function stringField(payload: unknown, field: string): string {
  const value = payloadOf(payload)[field];
  if (typeof value !== 'string') {
    throw new Error(`missing "${field}" in the request`);
  }
  return value;
}

const epochSeconds = () => Math.floor(Date.now() / 1000);

/** `version` is read only by `status`: a failure to determine it must not break the other commands. */
export function makeCommands(configDir: string, version: string | (() => string), now: () => number = epochSeconds, holds?: HoldTable, reachability?: ReachabilityProbe, hooks: { /** The writer of the audit log of the running daemon (the chain head is in its memory): the report of a failed admin action goes through it (decision 125). Absent in-process: the report is appended to audit.log under a lock. */ audit?: (entry: Record<string, Json>) => void; /** The log of the running daemon: one line per policy signed from the page, or refused (MACH-143). Absent in-process: no log line. */ log?: (line: string) => void; /** The introduction window of the running daemon (introductionService.ts). Absent in-process: its commands answer that a daemon is needed (the window lives in the memory of the daemon). */ introduction?: () => IntroductionService; /** LAN discovery of the running daemon (discoveryService.ts). */ discovery?: () => DiscoveryService; /** The admin machine was renamed from the page (decision 120): the daemon takes the name in its in-memory identity. */ onSelfRenamed?: (name: string) => void; /** The restart after an automatic update (restartGate.ts): what a restart would cut, and restart now or defer. Absent without a daemon. */ restart?: { activity: () => Activity; request: (version: string) => RestartRequest }; /** Tests: the wake plumbing (a fake sender, interfaces and clock) of the Wake button. */ wake?: Partial<WakeIo>; /** Tests: peers on loopback are reachable. */ allowLoopbackPeers?: boolean } = {}) {
  const everyone = (self: MachineIdentity): MachineEntry[] => [{ uuid: self.uuid, name: self.name }, ...loadNetwork(configDir, now()).directory.machines()];
  // ONE login service per daemon: the console login started from the page keeps its state here (the page reads it while the admin confirms in the relay console).
  const adminLogin = createAdminLoginService(configDir);
  // ONE recorder per daemon: it keeps the flood guard of the page (decision 125).
  const failures = createAdminFailureRecorder({ configDir, now, ...(hooks.audit !== undefined ? { write: hooks.audit } : {}) });
  // The audit lines of `machine admin share-key` and `machine admin key accept|reject` (decision 177): ids and results only, written by the one writer that holds the chain head.
  const keyCopyAudit = createKeyCopyAuditor({ configDir, now, ...(hooks.audit !== undefined ? { write: hooks.audit } : {}) });
  // The audit line of a policy signed by `machine admin allow | block | allow-set | cmd-alias | sign-policy` (MACH-149), by the one writer that holds the chain head.
  const policyAudit = createPolicyAuditor({ configDir, now, ...(hooks.audit !== undefined ? { write: hooks.audit } : {}) });
  // Decision 125 (4): a machine that did not store the documents of an action leaves a line in THIS (the admin) machine's audit log. A line that cannot be written is told in the answer.
  const withDeliveryRecord = <A extends object>(answer: A, action: AdminAction): A => {
    const warning = failures.deliveries(action, answer);
    return warning === undefined ? answer : { ...answer, auditWarning: warning };
  };
  const noDaemon = (): { ok: false; reason: 'no-daemon'; message: string } => ({
    ok: false,
    reason: 'no-daemon',
    message: 'the introduction window lives in the memory of the daemon of this machine, and no daemon answered: start it (`machine daemon`, or `machine startup enable` to start it at login), then run the command again',
  });
  return {
    /** The state of LAN discovery in the running daemon (lan-discovery.md 7): the status line and the interfaces. Read-only. */
    discoveryStatus(): ({ ok: true } & DiscoveryServiceStatus) | { ok: false; reason: 'no-daemon'; message: string } {
      if (hooks.discovery === undefined) {
        return { ok: false, reason: 'no-daemon', message: 'LAN discovery lives in the daemon of this machine, and no daemon answered: start it (`machine daemon`, or `machine startup enable`)' };
      }
      return { ok: true, ...hooks.discovery().status() };
    },

    /** Re-reads the mode, the interfaces and the introduction window now (the daemon also does it every 2 s), then answers the state. */
    async discoveryRefresh(): Promise<({ ok: true } & DiscoveryServiceStatus) | { ok: false; reason: 'no-daemon'; message: string }> {
      if (hooks.discovery === undefined) {
        return { ok: false, reason: 'no-daemon', message: 'LAN discovery lives in the daemon of this machine, and no daemon answered: start it (`machine daemon`, or `machine startup enable`)' };
      }
      await hooks.discovery().refresh();
      return { ok: true, ...hooks.discovery().status() };
    },

    /** Opens the introduction window (relay-free.md 3.1): the key is in this answer and nowhere else. */
    introductionOpen(payload?: unknown): Promise<IntroductionOpenAnswer> | { ok: false; reason: 'no-daemon'; message: string } {
      if (hooks.introduction === undefined) {
        return noDaemon();
      }
      const minutes = payloadOf(payload)['minutes'];
      return hooks.introduction().open(typeof minutes === 'number' ? { minutes } : {});
    },

    /** Closes the window (audited) and answers its state. */
    introductionClose(): IntroductionStatusAnswer | { ok: false; reason: 'no-daemon'; message: string } {
      return hooks.introduction === undefined ? noDaemon() : hooks.introduction().close();
    },

    /** Read-only: whether the window is open, until when, the candidate waiting. Never the key. */
    introductionStatus(payload?: unknown): IntroductionStatusAnswer | { ok: false; reason: 'no-daemon'; message: string } {
      const since = payloadOf(payload)['since'];
      return hooks.introduction === undefined ? noDaemon() : hooks.introduction().status(typeof since === 'number' ? since : 0);
    },

    /** The candidacy waiting in the window, in the shape of a relay candidacy (for `machine admin approve`). */
    introductionCandidacies(): { ok: true; candidacies: IntroductionCandidacy[] } | { ok: false; reason: 'no-daemon'; message: string } {
      return hooks.introduction === undefined ? noDaemon() : { ok: true, candidacies: hooks.introduction().candidacies() };
    },

    /** The decision of the approver: the sealed approval (or a rejection) is forwarded to the waiting candidate. */
    introductionDecide(payload?: unknown): IntroductionDecideAnswer | { ok: false; reason: 'no-daemon'; message: string } {
      if (hooks.introduction === undefined) {
        return noDaemon();
      }
      const p = payloadOf(payload);
      return hooks.introduction().decide({ id: typeof p['id'] === 'string' ? p['id'] : '', ...(p['approval'] !== undefined ? { approval: p['approval'] } : {}), ...(p['reject'] === true ? { reject: true as const } : {}) } as IntroductionDecision);
    },

    /** After an approval: one sealed, admin-signed document for the approved machine, handed over its introduction session (relay-free.md section 10). */
    introductionDeliver(payload?: unknown): Promise<IntroductionDeliverAnswer> | { ok: false; reason: 'no-daemon'; message: string } {
      if (hooks.introduction === undefined) {
        return noDaemon();
      }
      const p = payloadOf(payload);
      return hooks.introduction().deliver(typeof p['id'] === 'string' ? p['id'] : '', p['document']);
    },

    /** Nothing more comes for the approved machine. */
    introductionFinish(payload?: unknown): ReturnType<IntroductionService['finish']> | { ok: false; reason: 'no-daemon'; message: string } {
      if (hooks.introduction === undefined) {
        return noDaemon();
      }
      const p = payloadOf(payload);
      return hooks.introduction().finish(typeof p['id'] === 'string' ? p['id'] : '');
    },

    /** One audit line of an admin key copy (sent, accepted, rejected): ids and results only, validated field by field. Answers whether it was written, never throws. */
    adminKeyCopyAudit(payload?: unknown): KeyCopyAuditAnswer {
      return keyCopyAudit.record(payload);
    },

    /** The audit line of a policy signed by a CLI command (MACH-149): a report of counts and words, validated field by field, one audit line and one log line. Answers whether it was written, never throws. */
    adminPolicySignedAudit(payload?: unknown): PolicyAuditAnswer {
      const answer = policyAudit.record(payload);
      (hooks.log ?? (() => undefined))(answer.ok ? answer.line : `[warn] ${answer.message}`);
      return answer;
    },

    /**
     * A failed admin action (decision 125): the page and the CLI report it here so that it leaves ONE line in this machine's audit log, labelled by its origin. Never a passphrase,
     * a key or a signed payload: the report has no field for them. Answers whether the line was written, never throws.
     */
    adminActionFailed(payload?: unknown): RecordAnswer {
      return failures.record(payload);
    },

    /**
     * `machine admin login` from the page (admin-ui.md): starts the console login in the background and answers the code to compare, or why it cannot start. Never replaces a
     * token, never answers the token or the device code (the answer is what the page may show).
     */
    adminLoginStart(): Promise<AdminLoginAnswer> {
      return adminLogin.start();
    },

    /** The state of the login started from the page: idle, waiting (the code), approved or failed (the cause). */
    adminLoginStatus(): AdminLoginAnswer {
      return adminLogin.status();
    },

    /** Stops the wait of the login started from the page: nothing is stored. */
    adminLoginCancel(): AdminLoginAnswer {
      return adminLogin.cancel();
    },

    status(): StatusAnswer | NotInitialized {
      const self = selfOf(configDir);
      if ('initialized' in self) {
        return self;
      }
      const network = loadNetwork(configDir, now());
      // A revoked registration is listed in `revoked` (with its uuid and date), not as a problem of the network.
      const problems = network.problems.filter((p) => !/: registration revoked \(/.test(p));
      let revocation: Pick<StatusAnswer, 'revocationVersion' | 'peersBehind'> = {};
      if (network.enrolled) {
        try {
          const own = revocationState(configDir);
          const seen = readRevocationSeen(configDir, (warning) => problems.push(warning));
          const behind = network.directory.machines().flatMap((m) => {
            const s = seen[m.uuid];
            return s !== undefined && s.digest !== own.digest ? [{ uuid: m.uuid, name: m.name, revocationVersionSeen: s.version, seenAt: s.at }] : [];
          });
          revocation = { revocationVersion: own.version, peersBehind: behind };
        } catch (e) {
          problems.push(`revocation catch-up state unavailable: ${(e as Error).message}`);
        }
      }
      let revoked: RevokedMachine[] = [];
      let reenrolled: ReenrolledMachine[] = [];
      if (network.enrolled) {
        try {
          revoked = revokedMachines(configDir, now());
          reenrolled = reenrolledMachines(configDir, now());
        } catch (e) {
          problems.push(`the revoked machines are not listed: ${(e as Error).message}`);
        }
      }
      return {
        initialized: true,
        uuid: self.uuid,
        name: self.name,
        version: typeof version === 'string' ? version : version(),
        enrolled: network.enrolled,
        peers: network.directory.machines().length,
        ...(network.policy ? { policyVersion: network.policy.version } : {}),
        policyMode: network.policyMode,
        ...(network.localPolicyKeyId !== undefined ? { localPolicyKeyId: network.localPolicyKeyId } : {}),
        ...revocation,
        ...(revoked.length > 0 ? { revoked } : {}),
        ...(reenrolled.length > 0 ? { reenrolled } : {}),
        problems,
        configDir,
        ...(network.enrolled ? {} : { note: NOT_ENROLLED_NOTE }),
      };
    },

    list(): ListAnswer | NotInitialized {
      const self = selfOf(configDir);
      if ('initialized' in self) {
        return self;
      }
      const network = loadNetwork(configDir, now());
      const aliases = networkAliasMap(configDir);
      const aliasesOf = (uuid: string): string[] => Object.entries(aliases).filter(([, to]) => to === uuid).map(([alias]) => alias);
      let revocationWarning: string | undefined;
      const seen = readRevocationSeen(configDir, (warning) => (revocationWarning = `the revocation versions are not shown: ${warning}`));
      return {
        initialized: true,
        self: { uuid: self.uuid, name: self.name, aliases: aliasesOf(self.uuid) },
        peers: network.directory.machines().map((p) => ({
          ...p,
          aliases: aliasesOf(p.uuid),
          ...(seen[p.uuid] ? { revocationVersionSeen: seen[p.uuid]?.version as number, revocationSeenAt: seen[p.uuid]?.at as number } : {}),
        })),
        ...(revocationWarning ? { revocationWarning } : {}),
        enrolled: network.enrolled,
        policyMode: network.policyMode,
        ...(network.enrolled ? {} : { note: NOT_ENROLLED_NOTE }),
      };
    },

    /** The Machines page: who receives request notices and which machine holds the list (request-notices.md). Local files only, read-only. */
    noticeHolders(): NoticeHoldersAnswer | NotInitialized {
      const self = selfOf(configDir);
      if ('initialized' in self) {
        return self;
      }
      return noticeHolders(configDir, now());
    },

    /**
     * Can this machine reach each trusted peer DIRECTLY now (decision 86)? In the daemon: the answer of the background probe, from memory, at once (asking
     * starts the probing for a while). In-process (no daemon): one probe of every peer, a few seconds at most. Never starts a wake, sends nothing.
     */
    async reachability(): Promise<ReachabilityAnswer | NotInitialized> {
      const self = selfOf(configDir);
      if ('initialized' in self) {
        return self;
      }
      if (reachability !== undefined) {
        return answerOf(reachability.ask(), now());
      }
      return await reachabilityOnce(configDir, now);
    },

    /**
     * After an Allow (decision 86): is the request still held, or how did the hold end? For this machine from the hold table and the outcomes kept here, for
     * another machine from the notices it sent. `unknown` is never a success. Read-only.
     */
    holdProgress(payload?: unknown): HoldProgressAnswer {
      return holdProgressCommand(configDir, payload, now(), holds);
    },

    /** What a restart of this daemon would cut: held requests and running remote commands (the post-update of an automatic update asks before it restarts the daemon). */
    updateActivity(): Activity {
      if (hooks.restart === undefined) {
        throw new Error('this command needs the running daemon (it counts the requests it holds): start it with `machine startup enable` or `machine daemon`');
      }
      return hooks.restart.activity();
    },

    /** An update was installed: restart this daemon now when nothing would be cut, else defer (restartGate.ts). Answers what was decided. */
    restartForUpdate(payload?: unknown): RestartRequest {
      if (hooks.restart === undefined) {
        throw new Error('this command needs the running daemon: start it with `machine startup enable` or `machine daemon`');
      }
      return hooks.restart.request(stringField(payload, 'version'));
    },

    /** The Requests page of the module (decision 73): the pending list and the last history entries of this machine's audit log. Read-only. */
    requests(): RequestsAnswer {
      return requestsAnswer(configDir, {}, now());
    },

    /** The Activity page (run-log.md): the commands this machine sent and received, filtered and paginated. Read-only. */ // run-log
    activity(payload?: unknown): ActivityAnswer { // run-log
      return activityFromPayload(configDir, payload, now()); // run-log
    }, // run-log

    /** The Allowed page: what every machine allows (the policy installed here, the policies signed here), the data of `machine allowed`. Read-only. */
    allowed(): AllowedAnswer {
      return allowedAnswer(configDir, now());
    },

    /** The Requests page, remote section (decision 74): forwards a request signed in the browser with the admin key to a peer. Read-only; signs nothing. */
    remoteRequests(payload?: unknown): Promise<RemoteRequestsAnswer> {
      return remoteRequestsCommand(configDir, payload, now());
    },

    /** The Wake button of the Requests page (MACH-250): the same wake as `machine wake <machine>` for ONE peer, on the Wake click, or before the page signs a policy read (MACH-260, `ifConfigured`). */
    async wakePeer(payload?: unknown): Promise<WakePeerAnswer> {
      const answer = await wakePeerCommand(configDir, payload, now(), { ...(hooks.wake !== undefined ? { wake: hooks.wake } : {}), ...(hooks.allowLoopbackPeers === true ? { allowLoopbackPeers: true } : {}) });
      // The machine answered: the reachability the page and `machine list` read is refreshed now, not at the next round of the probe.
      if (answer.ok && answer.skipped !== true) {
        await reachability?.refreshPeer(answer.peer.uuid);
      }
      return answer;
    },

    /** After `machine wake` ran in a terminal: the same refresh of the reachability of ONE machine, for the running daemon. In-process (no daemon) there is nothing to refresh. */
    async peerAwake(payload?: unknown): Promise<{ ok: boolean; refreshed: boolean }> {
      const peer = typeof payload === 'object' && payload !== null ? (payload as { peer?: unknown }).peer : undefined;
      if (typeof peer !== 'string') {
        return { ok: false, refreshed: false };
      }
      return { ok: true, refreshed: reachability === undefined ? false : await reachability.refreshPeer(peer) };
    },

    /** The Requests page when a peer does not answer (MACH-250): the last good read of that peer and what this machine asked it for, from local files only. No connection, no wake. */
    remoteRequestsKept(payload?: unknown): KeptRequestsAnswer {
      return remoteRequestsKeptCommand(configDir, payload, now());
    },

    /** The page, before a change of ANOTHER machine (MACH-174 D1): forwards the policy-read request the browser signed to the machine and answers with the verified base, or the choice to sign on the last verified copy. Read-only; signs nothing. */
    policyRead(payload?: unknown): Promise<PolicyReadPageAnswer> {
      return policyReadCommand(configDir, payload, now());
    },

    /** The Requests page, remote section, WITHOUT the admin key (D-requests-peek): asks a peer that lists this machine as a notice recipient. Read-only; signs nothing. */
    remoteRequestsPeek(payload?: unknown): Promise<RemoteRequestsAnswer> {
      return remoteRequestsPeekCommand(configDir, payload, now());
    },

    /**
     * The sets of commands that other machines asked THIS machine for (allow-set-request.md, slice 2): `{op: 'open'}` lists the ones that wait, `{op: 'resolve', ...}` marks
     * entries declined or denies one. Restricting only; the audit line goes through the writer of the daemon when it runs.
     */
    allowSetLocal(payload?: unknown): LocalSetsAnswer {
      return allowSetLocalCommand(configDir, payload, now(), hooks.audit);
    },

    /**
     * A set held on ANOTHER machine, resolved from the Requests page (allow-set-request.md, slice 3): entries marked declined, or the set denied. Sends `allow-set-resolve`
     * over the authenticated channel; the target accepts it only from a machine of its notice-recipients list. Restricting only, no signature.
     */
    allowSetResolveRemote(payload?: unknown): Promise<ResolveOnPeerResult> {
      return allowSetResolveRemoteCommand(configDir, payload, now());
    },

    /**
     * The Deny of a request held on ANOTHER machine (decision 85): sends `request-deny` to that machine over the authenticated channel. Restricting
     * only, no signature; the target accepts it only from a machine of its notice-recipients list.
     */
    denyRemote(payload?: unknown): Promise<DenyOnPeerResult & { peer?: { uuid: string; name: string } }> {
      return denyRemoteCommand(configDir, payload, now());
    },

    /**
     * The Allow button of the Requests page (decision 76). The page unlocks the admin key and signs IN THE BROWSER; the daemon only serves the
     * ENCRYPTED key file, answers what the page needs before it asks the passphrase, and verifies and delivers the signed result. It never
     * receives a passphrase or an unlocked key and signs nothing.
     */
    adminKeyFile(): ReturnType<typeof adminKeyText> {
      return adminKeyText(configDir);
    },

    adminIdentity(): ReturnType<typeof adminIdentity> {
      return adminIdentity(configDir);
    },

    allowContext(payload?: unknown): ReturnType<typeof allowContext> {
      return allowContext(configDir, payload, now());
    },

    submitPolicy(payload?: unknown): Promise<SubmitAnswer> {
      // Direct delivery first (decision 86): the target takes the signed document over the peer channel; the relay inbox only when it cannot.
      // MACH-143: the audit line of a signed policy goes through the writer of the daemon (it holds the chain head); in-process, a locked append like the other admin lines.
      const audit = hooks.audit ?? ((entry: Record<string, Json>): void => {
        const file = join(configDir, 'audit.log');
        withFileLock(file, () => new FileAuditLog(file).write(entry));
      });
      return submitPolicy(configDir, payload, now(), { direct: directDeliveryFor(configDir, { now }), audit, ...(hooks.log !== undefined ? { log: hooks.log } : {}) });
    },

    /**
     * Approve from the page (admin-ui.md). The page builds and signs the approval IN THE BROWSER; the daemon of the machine that holds the admin key serves
     * what the page needs before the passphrase (`approveContext`) and, once the page signed, verifies and imports the candidate (`importCandidate`). No
     * passphrase or unlocked key ever reaches it, and it signs nothing.
     */
    approveContext(payload?: unknown): ReturnType<typeof approveContext> {
      return approveContext(configDir, payload, now());
    },

    importCandidate(payload?: unknown): Promise<ImportCandidateAnswer> {
      return importCandidate(configDir, payload, now());
    },

    /**
     * Approve from the page, lot 5: after the approval, delivers the peer documents and the list of notice recipients the page signed, so the other peers learn the
     * new machine. Verified against the pinned admin key and the ids derived here, then sent by the code of `machine admin resend` (direct first, relay inbox
     * as fallback). Signs nothing; a failure never undoes the approval and names the retry command.
     */
    async approveDistribute(payload?: unknown): Promise<ApproveDistributeAnswer | { ok: false; reason: 'no-daemon'; message: string }> {
      const p = payloadOf(payload);
      // The machine approved through the introduction window of this daemon (relay-free.md section 10, `machine admin approve` of an introduction): its documents ride its
      // introduction session (it has no address here and its key is not pinned yet), the others go the usual way, and the session is finished after the delivery.
      if ('introductionId' in p) {
        const { introductionId, ...rest } = p;
        if (typeof introductionId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(introductionId) || typeof rest['candidateUuid'] !== 'string') {
          return withDeliveryRecord(await approveDistribute(configDir, { ...rest, introductionId }, now()), 'approve');
        }
        if (hooks.introduction === undefined) {
          return noDaemon();
        }
        const service = hooks.introduction();
        const direct = directFor(
          configDir,
          now,
          {
            intro: {
              deliver: async (id, document) => {
                const sent = await service.deliver(id, document);
                if (!sent.ok) {
                  throw new Error(sent.message);
                }
              },
            },
            id: introductionId,
            uuid: rest['candidateUuid'],
          },
        );
        const answer = await approveDistribute(configDir, rest, now(), { direct });
        // Nothing more comes for the approved machine (best effort: a session that ended already is nothing to report here, the delivery report says what was not delivered).
        if (answer.ok) {
          service.finish(introductionId);
        }
        return withDeliveryRecord(answer, 'approve');
      }
      return withDeliveryRecord(await approveDistribute(configDir, payload, now(), { direct: directDeliveryFor(configDir, { now }) }), 'approve');
    },

    /**
     * Revoke from the page (admin-ui.md). `revokeContext` serves what the page needs before the passphrase; `revokeApply` verifies the revocation list and the documents the
     * page signed IN THE BROWSER against the pinned admin key, installs the list here, then tells the peers like `machine admin revoke` (direct first, relay inbox as
     * fallback) and removes the revoked machine from the relay. No passphrase or unlocked key reaches it, and it signs nothing; a failed delivery never undoes the revocation.
     */
    revokeContext(payload?: unknown): ReturnType<typeof revokeContext> {
      return revokeContext(configDir, payload, now());
    },

    async revokeApply(payload?: unknown): Promise<RevokeApplyAnswer> {
      return withDeliveryRecord(await revokeApply(configDir, payload, now(), { direct: directDeliveryFor(configDir, { now }) }), 'revoke');
    },

    /**
     * Rename from the page (admin-ui.md). `renameContext` serves what the page needs before the passphrase; `renameApply` verifies the re-issued registration and the
     * documents the page signed IN THE BROWSER against the pinned admin key and against the rename it plans itself from what it holds, installs the registration here
     * (the pair secret is kept), then tells the machines like `machine admin rename` (direct first, relay inbox as fallback). No passphrase or unlocked key reaches it, and
     * it signs nothing; a failed delivery never undoes the rename.
     */
    renameContext(payload?: unknown): ReturnType<typeof renameContext> {
      return renameContext(configDir, payload, now());
    },

    async renameApply(payload?: unknown): Promise<RenameApplyAnswer> {
      return withDeliveryRecord(await renameApply(configDir, payload, now(), { direct: directDeliveryFor(configDir, { now }), ...(hooks.onSelfRenamed !== undefined ? { onSelfRenamed: hooks.onSelfRenamed } : {}) }), 'rename');
    },

    /**
     * Network aliases from the page (decision 116, admin-ui.md). `aliasesContext` serves what the page needs before the passphrase; `aliasesApply` verifies the list the
     * page signed IN THE BROWSER (one alias added or removed, re-planned here) and its documents against the pinned admin key, installs the list here, then sends it like
     * `machine admin alias send`. No passphrase or unlocked key reaches it, and it signs nothing; a failed delivery never undoes the change.
     */
    aliasesContext(payload?: unknown): ReturnType<typeof aliasesContext> {
      return aliasesContext(configDir, payload, now());
    },

    async aliasesApply(payload?: unknown): Promise<AliasesApplyAnswer> {
      return withDeliveryRecord(await aliasesApply(configDir, payload, now(), { direct: directDeliveryFor(configDir, { now }) }), 'alias');
    },

    /**
     * Notice recipients from the page (request-notices.md, admin-ui.md). `noticeRecipientsContext` serves what the page needs before the passphrase; `noticeRecipientsApply`
     * verifies the list and the documents the page signed IN THE BROWSER against the pinned admin key, installs the list here, then tells the machines like
     * `machine admin notify-to` (direct first, relay inbox as fallback). No passphrase or unlocked key reaches it, and it signs nothing; a failed delivery never undoes the list.
     */
    noticeRecipientsContext(payload?: unknown): ReturnType<typeof noticeRecipientsContext> {
      return noticeRecipientsContext(configDir, payload, now());
    },

    async noticeRecipientsApply(payload?: unknown): Promise<NoticeRecipientsApplyAnswer> {
      return withDeliveryRecord(await noticeRecipientsApply(configDir, payload, now(), { direct: directDeliveryFor(configDir, { now }) }), 'notice-recipients');
    },

    /**
     * Retry delivery (admin-ui.md): sends again the documents an approval or a revocation from the page could not store. They are the ones the page signed and this daemon
     * verified, kept in memory only (never on disk), verified again here. No passphrase, nothing signed; lost when the daemon restarts (then `machine admin resend`).
     */
    async retryDelivery(payload?: unknown): Promise<RetryDeliveryAnswer> {
      return withDeliveryRecord(await retryDelivery(configDir, payload, now(), { direct: directDeliveryFor(configDir, { now }) }), 'delivery-retry');
    },

    /**
     * The payloads of the requests held right now (decision 114, D1), escaped for the owner's screen (the rule to allow comes from the caller's declaration, shown by the requests listing, never from the payload). Only the daemon holds them
     * (memory only): run in-process there is none. Read-only, local, nothing is signed or sent.
     */
    heldInputs(): { ok: true; inputs: Record<string, { text: string; cut: boolean }> } {
      const inputs: Record<string, { text: string; cut: boolean }> = {};
      for (const hold of holds?.list() ?? []) {
        const payload = holds?.inputOf(hold.id);
        if (payload === undefined) {
          continue;
        }
        const shown = displayInput(payload);
        inputs[hold.id] = { text: shown.text, cut: shown.cut };
      }
      return { ok: true, inputs };
    },

    /**
     * The Deny of a request that a peer's `run --wait` holds (hold-for-approval.md): restricting, so it needs no signature (hard rule 4, only
     * restricting actions). Only the daemon holds requests: run in-process (no daemon) it says so instead of pretending.
     */
    deny(payload?: unknown): DenyAnswer {
      const id = stringField(payload, 'id');
      const rawReason = payloadOf(payload)['reason'];
      if (rawReason !== undefined && typeof rawReason !== 'string') {
        throw new Error('"reason" in the request must be text');
      }
      if (holds === undefined) {
        return { ok: false, reason: 'no-daemon', message: 'the machine daemon is not running, so no request is held: start it with `machine startup enable` (at login) or `machine daemon`' };
      }
      const denied = holds.deny(id, rawReason);
      if (!denied.ok) {
        return denied;
      }
      const { hold } = denied;
      return { ok: true, id: hold.id, peer: hold.peer, shell: hold.shell, command: hold.command };
    },

    /**
     * The Dismiss and Clear expired buttons of the Requests page (decision 100): a refused notice, or a held one past its deadline, leaves notices.json. Only
     * a display row goes: restricting and local, no signature, nothing is sent to the target, the audit log is never touched. Payload: `{ machine, id }` or `{ expired: true }`.
     */
    dismissNotice(payload?: unknown): DismissAnswer {
      const p = payloadOf(payload);
      const expected = 'expected {"machine": "<uuid of the machine that reported it>", "id": "<request id>"} or {"expired": true}';
      const extra = Object.keys(p).find((k) => k !== 'machine' && k !== 'id' && k !== 'expired');
      if (extra !== undefined) {
        throw new Error(`the field "${extra}" is not accepted by dismissNotice: ${expected}`);
      }
      if (p['expired'] !== undefined) {
        if (p['expired'] !== true || p['machine'] !== undefined || p['id'] !== undefined) {
          throw new Error(`"expired" must be true and alone: ${expected}`);
        }
        return dismissStoredNotices(configDir, { expired: true }, now());
      }
      const machine = p['machine'];
      const id = p['id'];
      if (typeof machine !== 'string' || !isUuid(machine)) {
        throw new Error(`"machine" must be the uuid of the machine that reported the notice: ${expected}`);
      }
      if (typeof id !== 'string' || !isUuid(id)) {
        throw new Error(`"id" must be the request id (a UUID): ${expected}`);
      }
      return dismissStoredNotices(configDir, { machine, id }, now());
    },

    resolve(payload?: unknown): ResolveAnswer {
      const self = selfOf(configDir);
      if ('initialized' in self) {
        return self;
      }
      const machines = everyone(self);
      const result = resolveMachineRef(stringField(payload, 'ref'), machines, networkAliasMap(configDir));
      if (!result.ok) {
        return result;
      }
      const machine = machines.find((m) => m.uuid === result.uuid);
      return { ...result, ...(machine ? { name: machine.name } : {}) };
    },
  };
}

export type MachineCommands = ReturnType<typeof makeCommands>;
