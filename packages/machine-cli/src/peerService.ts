import {
  APP_MESSAGE_ANSWER_TYPE,
  APP_MESSAGE_FRAME_TYPE,
  appMessageMaxBytes,
  MAX_APP_MESSAGES_PER_MINUTE,
  rightFor,
  impliedByEnrolment,
  type AppMessageAnswer,
  type MachineEvent,
  type MachineEventSink,
  isoAt,
  type MessageRightsBody,
  type RightResult,
  signAppMessageAck,
  verifyAppMessage,
  DEFAULT_TARGET_WAIT_CAP_SECONDS,
  MAX_ALLOW_SET_FRAMES_PER_MINUTE,
  MAX_ALLOW_SET_FRAME_BYTES,
  REQUESTS_LIST_MAX_SETS,
  decideAllowSetRequest,
  decideAllowSetResolve,
  decideAllowSetWithdraw,
  openSetViews,
  parseAllowSetResolve,
  shortDigest,
  verifyAllowSetRequest,
  verifyAllowSetWithdraw,
  type AllowSetAck,
  type AllowSetDecision,
  type AllowSetView,
  type AllowSetResolveAck,
  type AllowSetResolveDecision,
  type StoredAllowSet,
  HoldTable,
  ReplayCache,
  holdAnswerTimeoutMs,
  deniedMessage,
  waitedText,
  MAX_REQUESTS_LISTS_PER_MINUTE,
  MAX_REQUESTS_PEEKS_PER_MINUTE,
  REQUESTS_LIST_MAX_LIFETIME_SECONDS,
  authorizeRequestsPeek,
  notifyToFix,
  parseRequestsPeek,
  MAX_NOTICES_PER_MINUTE,
  parseRequestDeny,
  MAX_DELIVERS_PER_MINUTE,
  MAX_CARRY_PUTS_PER_MINUTE,
  parseCarryPut,
  parseCarryHave,
  parseCarryWant,
  parseCarryAckFrame,
  buildCarryDoc,
  buildCarryStored,
  carryHaveFor,
  type CarryStore,
  type SignedDocument,
  parseDeliverDocument,
  parseRequestNotice,
  parseAllowSetNotice,
  parseRequestNoticeEnd,
  type NoticeOutcome,
  type StoredNotice,
  buildRequestsListAnswer,
  verifyRequestsList,
  MAX_POLICY_READS_PER_MINUTE,
  MAX_OP_STATUS_PER_MINUTE,
  POLICY_OP_LEVEL,
  buildOpStatusAnswer,
  buildPolicyReadAnswer,
  buildPolicyReadPage,
  buildPolicyReadUnusable,
  parseOpStatusRequest,
  verifyPolicyRead,
  type OpStatusAnswer,
  type OpStatusView,
  type OpsStoreState,
  type PolicyReadAnswer,
  type PolicyReadData,
  type SignedPolicyOp,
  parseRevocationHello,
  shouldSendRevocations,
  type RequestsListAnswer,
  type RequestsListData,
  authorize,
  INPUT_MAX_BYTES_CEILING,
  checkAbsentInput,
  checkInputPayload,
  declarationCoverProblem,
  inputDigest,
  renewalNote,
  unallowableCommand,
  type CallerAsk,
  type InputDeclaration,
  type WaitingRenewal,
  NOTHING_WAS_HELD,
  newRequest,
  signRequest,
  verifyRequest,
  type Json,
  type PolicyBody,
  type PolicyMode,
  type SignedRevocation,
  type Shell,
  type SigningKeyPair, getErrorMessage,
  BLOB_CHUNK_BYTES,
  parseBlobGet,
  type BlobAbsent,
  type BlobChunk,
} from '@wadeck-app/machine-core';
import type { BlobStore } from './blobs/blobStore.js';
import { runCommand, type RunOptions, type RunResult } from '@wadeck-app/machine-exec/src/run.js';
import { DEFAULT_MAX_FRAME_BYTES, listenForPeers, type ListenOptions, type PeerListener, type PeerSession } from '@wadeck-app/machine-transport';
import type { PeerRecord } from './directory.js';
import { safe, type ApplyResult } from './documentApply.js';
import type { HandledRecorder } from './handledIds.js';
import { recordOwnAck } from './carryOwn.js';
import type { MachineIdentity } from './identity.js';
import { MAX_CATCHUPS_PER_MINUTE, RATE_LIMITED_MESSAGE, UNAVAILABLE_FRAME_MESSAGE, listsOfFrame, type RevocationSyncDeps } from './revocationSync.js';
import { MAX_FUTURE_SECONDS } from './network.js';
import { PeerRateLimiter } from './peerRateLimiter.js';
import type { AppMessageDeps } from './appMessageDeps.js';
import { noPolicyMessage } from './noPolicy.js';
import type { RequestNotifier } from './requestNotifier.js';
import type { AllowSetStore } from './allowSetsStore.js';
import { randomUUID } from 'node:crypto';

// The peer service: what a machine does with an authenticated peer connection. Every request goes through the same
// gates, in this order: signature and addressing, start time, authenticated source, replay, policy, concurrency, audit,
// execution. Anything that fails is refused with its cause and recorded in the audit log. No audit, no execution.

/** The id of a document as the carry frames name it (22 characters of unpadded base64url). */
const CARRY_ID = /^[A-Za-z0-9_-]{22}$/;

export const DEFAULT_TIMEOUT_MS = 60_000;
export const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;
export const DEFAULT_MAX_CONCURRENT = 4;
export const DEFAULT_MAX_REFUSALS_PER_SESSION = 20;
/**
 * Run requests (`run` frames, accepted, refused or held alike) one peer may send per rolling minute. 60 is one a second: a legit caller (a task project
 * firing several `machine run` per minute, a held request retried by hand) stays far below it, while a registered peer that loops cannot flood the audit
 * log or the CPU of this machine with signature checks. The revocation catch-up allows 30 per minute and the requests list 6: this one is the least strict
 * because it is the main traffic.
 */
export const MAX_RUNS_PER_PEER_PER_MINUTE = 60;
/** Later pages of one read of the restrictions (cursor above 0): a full store of 256 ops is a handful of pages. */
export const MAX_POLICY_READ_PAGES_PER_MINUTE = 60;
/** Client-side deadline: the server's command timeout plus a margin for the network and the output. */
export const DEFAULT_ANSWER_TIMEOUT_MS = DEFAULT_TIMEOUT_MS + 30_000;
/** How often a held request looks at the policy, the owner's Deny, the peer registration and the deadline. */
export const DEFAULT_HOLD_POLL_MS = 1000;
/**
 * The refusals a hold waits out: the command is not on the list yet, or its entry is used up or expired (an Allow fixes it: for the second kind it RENEWS the entry,
 * hold-for-approval.md "Renewal"). Anything else is refused as for a fresh request.
 */
// `deny-listed` (deny-list.md) is deliberately NOT here nor in NOTIFIED_REASONS: a block is final, nobody is asked, nothing is held.
const HOLDABLE_REASONS: readonly string[] = ['not-listed', 'no-policy', 'expired', 'exhausted'];
/** What the owner is told of a refusal that was answered without a hold (`--no-wait`): the command is not on the list. An used-up entry is a known one, not news. */
const NOTIFIED_REASONS: readonly string[] = ['not-listed', 'no-policy'];

/** What a caller reads when it sent a payload to a command that is not allowed yet and declared no rule for it (no payload content, the exact flags). */
export const MISSING_DECLARATION_MESSAGE =
  'this command is not allowed yet and the request carries an input without a declared rule: a held request shows its owner the rule to allow, and that rule comes from you, never from the payload. Add --stdin-format <text|json> --stdin-chars <families> [--stdin-max <n>k] to `machine run` (the families: `machine admin allow --help`); nothing was held, nothing ran';

/** The base64 text of the payload on the frame: strict (canonical) so that one payload has one spelling. Undefined when it is not base64. */
function decodeInputFrame(text: string): Uint8Array | undefined {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4 !== 0) {
    return undefined;
  }
  const bytes = Buffer.from(text, 'base64');
  return bytes.toString('base64') === text ? bytes : undefined;
}

/** The refusal that tells the caller why the payload was not accepted: what the entry (the one the caller's command matched) declares, checked in the order of the spec. */
export function inputRefusal(entry: { input?: InputDeclaration }, payload: Uint8Array | undefined, declared?: InputDeclaration): { reason: string; message: string; detail?: string } | undefined {
  if (payload === undefined) {
    const absent = entry.input === undefined ? undefined : checkAbsentInput(entry.input);
    return absent === undefined || absent.ok ? undefined : { reason: absent.reason, message: absent.message, detail: absent.message };
  }
  if (entry.input === undefined) {
    return {
      reason: 'input-not-allowed',
      message: 'this command is allowed without an input: its entry declares none, so no payload is accepted (the owner of this machine declares it with `machine admin allow <machine> ... --stdin text|json --stdin-chars <families> -- <command>`; the families are listed by `machine admin allow --help`)',
    };
  }
  // The declaration of the caller is untrusted input: it may only narrow what the entry accepts, else the request names the mismatch (no payload content).
  const mismatch = declared === undefined ? undefined : declarationCoverProblem(entry.input, declared);
  if (mismatch !== undefined) {
    return { reason: 'input-not-allowed', message: `the input rule declared by the caller is not covered by the entry that allows this command: ${mismatch}; declare a rule inside it (--stdin-format, --stdin-chars, --stdin-max of \`machine run\`), or ask the owner to widen the entry (\`machine admin allow --help\`)` };
  }
  const checked = checkInputPayload(payload, entry.input);
  return checked.ok ? undefined : { reason: checked.reason, message: checked.message, detail: checked.message };
}

export interface UsageStore {
  count(key: string): number;
  record(key: string): void;
}

export interface AuditSink {
  write(entry: Record<string, Json>): void;
}

/** `blob-get` frames per peer and minute (attachments.md section 4): 600 chunks of 512 KiB. */
export const MAX_BLOB_GETS_PER_MINUTE = 600;

export interface PeerServiceDeps {
  self: MachineIdentity;
  /** The `blob-get` frame (attachments.md section 4): attachment files of this machine, for a registered peer. Absent: it is an unknown message, as with an older build. */
  blobs?: Pick<BlobStore, 'readChunk'>;
  /** The introduction window of the daemon (introductionService.ts): what the listener does with a client key that is not registered. Absent: such a key is refused, as always. */
  onUnknownPeer?: ListenOptions['onUnknownPeer'];
  onRegisteredKnock?: ListenOptions['onRegisteredKnock'];
  directory: { lookup(identityPublicKey: string): PeerRecord | undefined };
  /** The policy currently in force on this machine, if any. */
  policy: () => PolicyBody | undefined;
  /** Who manages the allow list of this machine; only the wording of a refusal depends on it. Absent: the admin. */
  policyMode?: () => PolicyMode;
  /** The platform of THIS machine: reserved device names are refused for a `name` value on `windows`. Absent: this process's platform. */
  platform?: 'windows' | 'posix';
  usage: UsageStore;
  audit: AuditSink;
  /** Epoch seconds. */
  now: () => number;
  run?: (options: RunOptions) => Promise<RunResult>;
  timeoutMs?: number;
  maxOutputBytes?: number;
  maxConcurrent?: number;
  /** A session that collects more refusals than this is closed: a registered peer cannot flood the audit log. */
  maxRefusalsPerSession?: number;
  /** Connections refused before authentication (unknown key, wrong secret, flood): report them, never drop silently. */
  onConnectionRejected?: (reason: string) => void;
  /** Failures of the machine's own bookkeeping (audit, counters). Defaults to the error output. */
  onProblem?: (message: string) => void;
  /** Revocation catch-up between peers (revocationSync.ts). Absent: a `hello` is an unknown message, as with an older build. */
  revocation?: RevocationSyncDeps;
  /** Frame cap of the peer channel (default: the transport's). Also bounds the revocation list a peer can hand over. */
  maxFrameBytes?: number;
  /** The read-only `requests-list` exchange (decision 74). Absent: it is an unknown message, as with an older build. */
  requests?: RequestsListDeps;
  /** Hold of a refused request (`run --wait`, hold-for-approval.md). Absent: a wait is ignored and the refusal is answered at once, as with an older build. */
  holds?: HoldDeps;
  /** Told when a held request ends and when an allow set is decided (MACH-289), after the decision is recorded. Absent: nothing is published. */
  events?: MachineEventSink;
  /** Request notices received from other machines (request-notices.md). Absent: `request-notice` is an unknown message, as with an older build. */
  notices?: NoticeStoreDeps;
  /** Tells the notice recipients about held and refused requests (best effort, never awaited). Absent: nobody is told. */
  notifier?: RequestNotifier;
  /** The `request-deny` frame (decision 85): a machine of the notice-recipients list refuses a held request. Absent: it is an unknown message, as with an older build. */
  remoteDeny?: RemoteDenyDeps;
  /** The `deliver-document` frame (decision 86): the admin machine hands a sealed document straight to this machine. Absent: it is an unknown message, as with an older build. */
  documents?: DocumentDeliveryDeps;
  /** The `carry-put` frame (peer-fallback.md Part 1): documents for other machines. Needs `revocation` (the hello). Absent: it is an unknown message, as with an older build. */
  carry?: CarryDeps;
  /** The `allow-set-request` and `allow-set-withdraw` frames (allow-set-request.md): sets of commands a caller asks for. A set GRANTS NOTHING. Absent: they are unknown messages, as with an older build. */
  allowSets?: AllowSetDeps;
  /** The `app-message` frame (distributed-mode.md plan step 6): a direct message from a registered machine to a handler of this build. Absent: it is an unknown message, as with an older build. */
  appMessages?: AppMessageDeps;
  /** The read-only `policy-read` frame (policy-read-from-target.md): the admin reads the signed policy this machine enforces now. Absent: it is an unknown message, as with an older build. */
  policyRead?: PolicyReadDeps;
  /**
   * Q3 (carriers.md, threat T-180): resolves when `run` requests may be served. After a start the daemon holds them for at most 5 s while the first carrier round
   * brings what peers hold for this machine (a restriction). Only `run` waits. Absent: no wait.
   */
  startBarrier?: () => Promise<void>;
  /** The unsigned, display-only `op-status` frame (policy-deltas-candidate.md 3.2): what became of the restriction ops the sender signed. Absent: it is an unknown message, as with an older build. */
  opStatus?: OpStatusDeps;
}

export interface OpStatusDeps {
  /** What the store holds about ops. Throws, naming the file and the fix, when it cannot be read at all. */
  read: () => OpStatusView;
}

/** What a v 2 `policy-read` (restrictions) reads from the store of this machine: one consistent view, paged by the service. */
export type PolicyReadOpsSource =
  /** Local mode (or no store question): the plain answer, no restrictions section. */
  | { kind: 'plain'; line: Omit<PolicyReadData, 'id' | 'now' | 'ops'> }
  | { kind: 'page'; line: Omit<PolicyReadData, 'id' | 'now' | 'ops'>; ops: { state: Extract<OpsStoreState, 'ok' | 'old-layout'>; opsLevel: number; gen: number; retained: SignedPolicyOp[] } }
  | { kind: 'unusable'; state: Exclude<OpsStoreState, 'ok' | 'old-layout'>; opsLevel: number; floor: number; message: string; reset?: { token: string; fileDigest: string; resetBase: number } };

export interface PolicyReadDeps {
  /** The pinned admin public key; undefined when this machine is not enrolled. */
  adminPublicKey: () => string | undefined;
  /** The policy line in force (mode, counters, signed document). Throws, with the file and the fix, when the store is inconsistent or unreadable. */
  read: () => Omit<PolicyReadData, 'id' | 'now'>;
  /** The restrictions read (request v 2). Absent: a v 2 request is refused `ops-read-unavailable`. */
  readOps?: () => PolicyReadOpsSource;
  /** MACH-382: the places in `body.defaults` that allows signed without a read keep; undefined: it cannot be said. */
  keptByWrites?: (body: PolicyBody) => number[] | undefined;
}

export interface AllowSetDeps {
  /** Where the sets are kept (a file: they outlive a restart). A damaged file throws with the fix. */
  store: AllowSetStore;
  /** The uuids of the signed notice-recipients list (the machines that may resolve a set); undefined when this machine holds none. May throw (damaged file). Absent: no machine may resolve. */
  recipients?: () => string[] | undefined;
}

export interface CarryDeps {
  /** The documents this machine holds for others (bounded). Saved to carry.json by `onChanged` (carryFile.ts). */
  store: CarryStore;
  /** Called after the store changed (a document stored or expired): the persistence layer writes it soon, coalesced. Must not throw. Absent: nothing is saved. */
  onChanged?: () => void;
  /** The pinned admin public key, undefined while this machine is not enrolled. */
  adminPublicKey: () => string | undefined;
  /** The identity key of the registration this machine holds for a uuid (checks the acks); undefined when it holds none (the ack is ignored and said). */
  identityKeyOf: (uuid: string) => string | undefined;
  /** The local switch (`machine carry`): `hold: false` refuses the documents of other machines with the fix. Absent: holds. */
  hold?: () => { hold: true } | { hold: false; fix: string };
  /** A document for another machine was stored here: the scheduler tries that machine once now (2026-12-24_carriers-contact-triggers.md, trigger e). Must not throw. */
  onStored?: (to: string) => void;
}

/** `carry-have`, `carry-want` and `carry-ack` frames per peer and minute (a round asks for up to 32 documents and sends a few lists). */
export const MAX_CARRY_FRAMES_PER_MINUTE = 120;

export interface DocumentDeliveryDeps {
  /** The SAME verification and installation as for a document of the relay inbox (documentApply.ts). Never trusts the sender: the document stands on the admin signature. */
  apply: (document: unknown) => ApplyResult;
  /**
   * The handled-id set SHARED with the relay inbox (carriers.md D-C15): the id of a document that is in force here is recorded, so a copy that the relay offers
   * later is deleted as superseded without running an installer. Absent: nothing is recorded (the relay copy is then applied again, harmlessly).
   */
  handled?: HandledRecorder;
}

export interface RemoteDenyDeps {
  /** The uuids of the signed notice-recipients list; undefined when this machine holds none. May throw (damaged file): the deny is refused with that message. */
  recipients: () => string[] | undefined;
}

/** Where received notices are kept: the peer service decides WHO sent them and WHEN; a failure here is reported, never thrown at the sender. */
export interface NoticeStoreDeps {
  record: (notice: StoredNotice, now: number) => void;
  end: (machine: string, id: string, now: number, outcome: NoticeOutcome, failure?: HoldFailure) => void;
}

/** Why a released hold did not end in a run: the refusal the caller got (`cannot-run`, with the message that names the fix). */
export interface HoldFailure {
  reason: string;
  message: string;
}

export interface HoldDeps {
  /** The holds of this daemon; the owner's Deny and the listing read the same table. */
  table: HoldTable;
  /** The longest wait this machine grants (default 30 min); a longer wait is capped and the answer says so. */
  capSeconds?: number;
  /** Poll interval of a hold (default 1 s): the delay between an Allow and the run is at most this. */
  pollMs?: number;
  /** Called after a hold started and after one ended (the table already changed): the inbox poll cadence follows. Must not throw; if it does it is reported and the request goes on. */
  onChange?: () => void;
  /** Called when a hold ended, with how (allowed, denied, deadline, ...): the Requests page of this machine shows it after an Allow. Must not throw; if it does it is reported and the request goes on. */
  onEnded?: (id: string, outcome: NoticeOutcome, failure?: HoldFailure) => void;
}

export interface RequestsListDeps {
  /** The pinned admin public key; undefined when this machine is not enrolled. */
  adminPublicKey: () => string | undefined;
  /** The pending groups of this machine's audit log, at most `limit` (the reader of machine-core, over audit.log). */
  list: (limit: number) => Omit<RequestsListData, 'id' | 'now'>;
  /**
   * The uuids of the admin-signed notice-recipients list; undefined when this machine holds none. May throw (damaged file).
   * Present: a machine of that list may read the requests with the unsigned `requests-peek` frame. Absent: `requests-peek` is an unknown message, as with an older build.
   */
  recipients?: () => string[] | undefined;
}

export type PeerAnswer =
  | { type: 'result'; id: string; exitCode: number | null; stdout: string; stderr: string; timedOut: boolean; truncated: boolean; outputNotUtf8: boolean; decodedFrom?: string; durationMs: number }
  | { type: 'refused'; id?: string; reason: string; message: string; allowedShells?: string[]; held?: HeldInfo; /** The clock of this machine, on a refused delivery (decision 88). */ peerNow?: number };

/** Present on the refusal of a request that was held: the wait applied and the wait asked for (`capped`: this machine shortened it). */
export interface HeldInfo {
  waitSeconds: number;
  requestedSeconds: number;
  capped: boolean;
}

/** What the next read of a session gave: a message, or the end of the connection. Never rejects, so it can be carried between a hold and the loop. */
type Watched = { kind: 'message'; message: unknown } | { kind: 'closed'; error: Error };
const watchNext = (session: PeerSession): Promise<Watched> =>
  session.next().then(
    (message): Watched => ({ kind: 'message', message }),
    (e: unknown): Watched => ({ kind: 'closed', error: e as Error }),
  );

/** The read of the session a hold left pending: the serve loop uses it instead of starting a second read. */
interface Carrier {
  watch?: Promise<Watched>;
}

type AllowedDecision = Extract<ReturnType<typeof authorize>, { allowed: true }>;
type Step = { ok: true; decision: AllowedDecision } | { ok: false; reason: string; message: string; logged: Record<string, Json>; allowedShells?: string[]; renewal?: WaitingRenewal };
/** `announce`: tells the page and the notice recipients how the hold ended, once it is known whether the released command could start. */
type Announce = (outcome: NoticeOutcome, failure?: HoldFailure) => void;
type HoldOutcome = { kind: 'decision'; decision: AllowedDecision; announce: Announce } | { kind: 'answer'; answer: PeerAnswer } | { kind: 'dropped' };

/** What the service sends: the answer of a `run`, or the answer of a `requests-list` (read-only, decision 74).*/
type ServiceAnswer = PeerAnswer | ReturnType<typeof buildCarryStored> | ReturnType<typeof buildCarryDoc> | ReturnType<typeof carryHaveFor> | RequestsListAnswer | PolicyReadAnswer | OpStatusAnswer | AllowSetAck | AllowSetResolveAck | AppMessageAnswer | BlobChunk | BlobAbsent |{ type: 'notice-ack'; id: string } | { type: 'deny-ack'; id: string } | { type: 'deliver-ack'; id: string; outcome: 'installed' | 'already-installed'; peerNow: number };


interface SyncState {
  helloSeen: boolean;
  listReceived: boolean;
}

class PeerService {
  private readonly replay = new ReplayCache();
  private readonly startedAt: number;
  private inFlight = 0;
  /** Remote commands being executed right now. */
  running(): number {
    return this.inFlight;
  }
  /** Set when the daemon starts to stop: why (`update`, `command`, `signal`...). A connection that ends after it ended because of the stop, and the audit says so. */
  private stoppingFor: string | undefined;
  /** Written before the listener closes: the audit line says what the stop cuts, so a held request that ends with it is explained (`machine log`). */
  stopping(reason: string): void {
    this.stoppingFor = reason;
    this.recordQuiet({ event: 'daemon-stopping', reason, holds: this.deps.holds?.table.list().length ?? 0, running: this.inFlight });
  }
  /** Peers that sent no hello, already audited once in this process. */
  private readonly helloMissing = new Set<string>();

  constructor(private readonly deps: PeerServiceDeps) {
    this.startedAt = deps.now();
  }

  /** Written before the first hold of this process: a restart ends every hold (memory only), so `machine requests` ignores what was held before it. */
  private startMarked = false;

  async serve(session: PeerSession): Promise<void> {
    const maxRefusals = this.deps.maxRefusalsPerSession ?? DEFAULT_MAX_REFUSALS_PER_SESSION;
    let refusals = 0;
    const sync: SyncState = { helloSeen: false, listReceived: false };
    this.open.add(session);
    try {
      await this.serveLoop(session, maxRefusals, sync, refusals, {});
    } finally {
      this.open.delete(session);
    }
  }

  private async serveLoop(session: PeerSession, maxRefusals: number, sync: SyncState, initialRefusals: number, carrier: Carrier): Promise<void> {
    let refusals = initialRefusals;
    for (;;) {
      const watched = await (carrier.watch ?? watchNext(session));
      carrier.watch = undefined;
      if (watched.kind === 'closed') {
        const why = getErrorMessage(watched.error);
        // A plain disconnect is normal; a broken frame or protocol error is something an admin wants to see.
        if (why !== 'connection closed') {
          this.recordQuiet({ event: 'session-error', source: session.peerId, error: why });
        }
        return;
      }
      const message = watched.message;
      // Every message re-checks the peer: revoked or removed since the session began means refused, then closed.
      if (!this.deps.directory.lookup(session.peerPublicKey)) {
        this.recordQuiet({ event: 'session-closed', source: session.peerId, reason: 'peer-revoked' });
        try {
          session.send({ type: 'refused', reason: 'peer-revoked', message: 'this machine no longer trusts you: your registration was revoked or removed' });
        } catch {
          // The session is going away anyway.
        }
        // The answer must leave before the socket is destroyed.
        setTimeout(() => session.close(), 50);
        return;
      }
      const type = typeof message === 'object' && message !== null ? (message as { type?: unknown }).type : undefined;
      if (this.deps.revocation && (type === 'hello' || type === 'revocations')) {
        const step = this.revocationFrame(session, message, type, sync, this.deps.revocation);
        if (step.refused) {
          refusals += 1;
        }
        for (const reply of step.replies) {
          try {
            session.send(reply);
          } catch (e) {
            if ((reply as { type?: unknown }).type !== 'revocations') {
              return;
            }
            // The list does not fit the frame cap: say so instead of leaving the peer waiting for it.
            this.recordQuiet({ event: 'revocation-catchup-unavailable', source: session.peerId, error: (e as Error).message });
            try {
              session.send({ type: 'revocations', unavailable: UNAVAILABLE_FRAME_MESSAGE });
            } catch {
              return;
            }
          }
        }
        if (step.close) {
          session.close();
          return;
        }
        if (refusals > maxRefusals) {
          this.recordQuiet({ event: 'session-closed', source: session.peerId, reason: 'too-many-refusals', refusals });
          session.close();
          return;
        }
        continue;
      }
      // Peer carriers (peer-fallback.md Part 1): only with a carry store AND the hello of the session (without `revocation` there is no hello to wait for).
      if (this.deps.carry && this.deps.revocation && (type === 'carry-put' || type === 'carry-have' || type === 'carry-want' || type === 'carry-ack')) {
        const answer = type === 'carry-put' ? this.carryPutFrame(session, message, sync, this.deps.carry) : this.carryExchangeFrame(session, message, type, sync, this.deps.carry);
        if (answer !== undefined) {
          if (answer.type === 'refused') {
            refusals += 1;
          }
          try {
            session.send(answer);
          } catch {
            return;
          }
        }
        if (refusals > maxRefusals) {
          this.recordQuiet({ event: 'session-closed', source: session.peerId, reason: 'too-many-refusals', refusals });
          session.close();
          return;
        }
        continue;
      }
      if (this.deps.revocation && type === 'run' && !sync.helloSeen && !this.helloMissing.has(session.peerId)) {
        // An older build: served as before, the absence is recorded once so the admin knows which machine cannot catch up.
        this.helloMissing.add(session.peerId);
        this.recordQuiet({ event: 'revocation-hello-missing', source: session.peerId });
      }
      let answer: ServiceAnswer;
      try {
        const handled = await this.handle(session, message, carrier);
        // A request held and then dropped (the connection ended): nothing to answer.
        if (handled === undefined) {
          return;
        }
        answer = handled;
      } catch (e) {
        // Never let one request take the daemon down.
        this.problem(`internal error while handling a request from ${session.peerId}: ${(e as Error).message}`);
        answer = { type: 'refused', reason: 'internal-error', message: `this machine could not process the request (${(e as Error).message}); nothing was run` };
      }
      if (answer.type === 'refused') {
        refusals += 1;
      }
      try {
        session.send(answer);
      } catch {
        return;
      }
      if (refusals > maxRefusals) {
        this.recordQuiet({ event: 'session-closed', source: session.peerId, reason: 'too-many-refusals', refusals });
        session.close();
        return;
      }
    }
  }

  private readonly catchupLimiter = new PeerRateLimiter(MAX_CATCHUPS_PER_MINUTE, 'revocation-catchup-rate-limited', () => this.deps.now(), (e) => this.recordQuiet(e));
  /** Open authenticated sessions: when a peer becomes revoked, every one of its sessions is closed. */
  private readonly open = new Set<PeerSession>();

  /** Close every open session whose peer is no longer in the directory (revoked, expired, removed). Returns how many were closed. */
  revalidate(): number {
    let closed = 0;
    for (const session of [...this.open]) {
      if (this.deps.directory.lookup(session.peerPublicKey)) {
        continue;
      }
      this.recordQuiet({ event: 'session-closed', source: session.peerId, reason: 'peer-revoked' });
      this.open.delete(session);
      session.close();
      closed += 1;
    }
    return closed;
  }

  private readonly runLimiter = new PeerRateLimiter(MAX_RUNS_PER_PEER_PER_MINUTE, 'run-rate-limited', () => this.deps.now(), (e) => this.recordQuiet(e));

  private rateLimited(peerId: string): boolean {
    return this.catchupLimiter.hit(peerId);
  }

  /** The revocation frames of a session: `hello` (answered with ours, then ALL our lists when the digests differ) and `revocations` (no answer). */
  private revocationFrame(session: PeerSession, message: unknown, type: unknown, sync: SyncState, revocation: RevocationSyncDeps): { replies: unknown[]; refused?: boolean; close?: boolean } {
    const refused = (reason: string, text: string) => ({ replies: [this.refuse(session, undefined, reason, text)], refused: true });
    if (type === 'hello') {
      if (sync.helloSeen) {
        return refused('duplicate-hello', 'a session carries one hello: the peer runs an incompatible version');
      }
      const parsed = parseRevocationHello(message);
      if (!parsed.ok) {
        return refused('bad-hello', parsed.message);
      }
      if (this.rateLimited(session.peerId)) {
        return refused('rate-limited', RATE_LIMITED_MESSAGE);
      }
      let local;
      try {
        local = revocation.state();
      } catch (e) {
        // The detail stays in the local log: the peer only learns that catch-up is unavailable.
        this.problem(`cannot read the revocation state (${(e as Error).message}): revocation catch-up is unavailable`);
        return refused('revocation-state-unavailable', 'this machine cannot read its revocation state: revocation catch-up is unavailable; its admin must fix it');
      }
      sync.helloSeen = true;
      try {
        revocation.seen(session.peerId, { version: parsed.hello.revocationVersion, digest: parsed.hello.revocationDigest });
      } catch (e) {
        this.problem(`cannot record the revocation version of ${session.peerId}: ${(e as Error).message}`);
      }
      const follow = shouldSendRevocations({ digest: local.digest, hasLists: local.lists.length > 0 }, { digest: parsed.hello.revocationDigest });
      const replies: unknown[] = [{ type: 'hello', revocationDigest: local.digest, revocationVersion: local.version, revocationsFollow: follow }];
      if (follow) {
        replies.push({ type: 'revocations', lists: local.lists });
      }
      return { replies };
    }
    if (!sync.helloSeen) {
      return refused('revocations-before-hello', 'a revocation list is accepted only after the hello of the session');
    }
    if (sync.listReceived) {
      return refused('duplicate-revocations', 'a session carries one revocation frame');
    }
    sync.listReceived = true;
    let lists: SignedRevocation[] = [];
    let firstProblem: { reason: string; message: string } | undefined;
    try {
      lists = listsOfFrame(message);
    } catch (e) {
      firstProblem = { reason: 'rejected', message: (e as Error).message.slice(0, 300) };
    }
    let accepted = 0;
    let refusedCount = 0;
    let changed = false;
    for (const list of lists) {
      const issuedAt = list.body?.issuedAt;
      try {
        // A list dated far ahead of this clock is dropped (it would sit above every later list); an older one is merged like any other.
        if (typeof issuedAt === 'number' && issuedAt > this.deps.now() + MAX_FUTURE_SECONDS) {
          throw Object.assign(new Error(`revocation refused (future): the list is dated ${issuedAt}, more than a day in the future of this machine's clock: check the clock of the machine that signed it`), { reason: 'future' });
        }
        if (revocation.install(list).changed) {
          changed = true;
        }
        accepted += 1;
      } catch (e) {
        refusedCount += 1;
        firstProblem ??= { reason: (e as { reason?: string }).reason ?? 'rejected', message: (e as Error).message.slice(0, 300) };
      }
    }
    if (accepted === 0 && firstProblem) {
      this.recordQuiet({ event: 'revocation-catchup-refused', source: session.peerId, ...firstProblem, lists: lists.length });
    } else {
      this.recordQuiet({ event: 'revocation-catchup', source: session.peerId, lists: lists.length, accepted, refused: refusedCount, changed, ...(firstProblem ? { firstProblem: firstProblem.message } : {}) });
    }
    // Merged lists can revoke the peer on this very session, or another peer with open sessions.
    this.revalidate();
    return { replies: [] };
  }

  private problem(message: string): void {
    (this.deps.onProblem ?? ((m: string) => process.stderr.write(`[machine] ${m}\n`)))(message);
  }

  private entry(entry: Record<string, Json>): Record<string, Json> {
    return { ts: new Date(this.deps.now() * 1000).toISOString(), ...entry };
  }

  /** Audit that must succeed (the entry guards an execution). */
  private recordStrict(entry: Record<string, Json>): void {
    this.deps.audit.write(this.entry(entry));
  }

  /** Audit that must not break the answer: a failure is reported, not thrown. */
  private recordQuiet(entry: Record<string, Json>): void {
    try {
      this.deps.audit.write(this.entry(entry));
    } catch (e) {
      this.problem(`cannot write the audit log (${(e as Error).message}): ${JSON.stringify(entry.event)}`);
    }
  }

  private refuse(session: PeerSession, id: string | undefined, reason: string, message: string, detail: Record<string, Json> = {}, allowedShells?: string[]): PeerAnswer {
    this.recordQuiet({ event: 'refused', source: session.peerId, reason, ...(id ? { id } : {}), ...detail });
    return { type: 'refused', ...(id ? { id } : {}), reason, message, ...(allowedShells !== undefined ? { allowedShells } : {}) };
  }

  private readonly appMessageLimiter = new PeerRateLimiter(MAX_APP_MESSAGES_PER_MINUTE, 'app-message-rate-limited', () => this.deps.now(), (e) => this.recordQuiet(e));

  /**
   * `app-message` (distributed-mode.md plan step 6): a DIRECT message from the authenticated peer to a handler registered in this build. Gates in order: rate,
   * size, shape, registered sender, origin = authenticated peer, rights manifest, envelope (signature, addressee, window, seal, right), handler exists, then
   * dedupe record-first + handler. Only `handled` and `duplicate` are acknowledged (signed); `in-doubt` (P-4 b) and `not-allowed` are not. A message grants
   * nothing and runs nothing but the registered handler. Audit lines hold id, topic, size, outcome: never the payload (hard rule 8).
   */
  private async appMessageFrame(session: PeerSession, message: unknown, app: AppMessageDeps): Promise<ServiceAnswer> {
    const { deps } = this;
    const now = deps.now();
    const signed = (message as { message?: unknown }).message;
    const claimed = (signed as { body?: { id?: unknown; origin?: unknown; topic?: unknown } } | null)?.body;
    const id = typeof claimed?.id === 'string' ? safe(claimed.id, 80) : undefined;
    if (this.appMessageLimiter.hit(session.peerId)) {
      return { type: 'refused', ...(id ? { id } : {}), reason: 'rate-limited', message: `too many app-messages from this machine (limit ${MAX_APP_MESSAGES_PER_MINUTE} per minute): nothing was looked at; send it again in a minute` };
    }
    let size: number;
    try {
      size = Buffer.byteLength(JSON.stringify(message));
    } catch {
      return this.refuse(session, id, 'bad-app-message', 'the frame cannot be read: the peer runs an incompatible version');
    }
    const limit = appMessageMaxBytes(claimed?.topic);
    if (size > limit + 1024) {
      return this.refuse(session, id, 'app-message-too-large', `the frame is ${size} bytes, this machine reads at most ${limit} bytes of message: send a reference (an id) instead of the data`);
    }
    const extra = Object.keys(message as object).filter((key) => key !== 'type' && key !== 'message');
    if (extra.length > 0) {
      return this.refuse(session, id, 'bad-app-message', `the frame has an unknown field "${safe(extra[0] as string, 40)}": the peer runs an incompatible version`);
    }
    if (this.deps.directory.lookup(session.peerPublicKey) === undefined) {
      return this.refuse(session, id, 'peer-revoked', 'this machine no longer trusts you: your registration was revoked or removed');
    }
    if (claimed?.origin !== session.peerId) {
      return this.refuse(session, id, 'source-mismatch', 'app-message refused: it names another origin than the machine authenticated on this connection (only a message sent by its origin, directly, is accepted)');
    }
    const topic = typeof claimed.topic === 'string' ? safe(claimed.topic, 64) : '?';
    let manifest: MessageRightsBody | undefined;
    try {
      manifest = app.rights();
    } catch (e) {
      this.problem(`app-message: ${(e as Error).message}`);
      return this.refuse(session, id, 'rights-unreadable', `this machine cannot read its message rights, nothing was handled: ${safe((e as Error).message, 400)}`);
    }
    let denied: Extract<RightResult, { ok: false }> | undefined;
    const verified = verifyAppMessage(signed, {
      selfUuid: deps.self.uuid,
      identityPrivateKeyPkcs8: deps.self.identity.privateKeyPkcs8,
      now,
      resolveOrigin: app.resolveOrigin,
      isAllowed: (origin, t) => {
        // verifyAppMessage got here only for a registered, non-revoked origin: the log topics need no manifest entry (D-LOG-13)
        if (impliedByEnrolment(t)) {
          return true;
        }
        const r = rightFor(manifest, origin, t, deps.self.uuid, app.nameOf !== undefined ? { nameOf: app.nameOf } : {});
        if (!r.ok) {
          denied = r;
        }
        return r.ok;
      },
    });
    const record = (outcome: string, extraFields: Record<string, Json> = {}): void => this.recordQuiet({ event: 'app-message', source: session.peerId, ...(id ? { id } : {}), topic, size, outcome, ...extraFields });
    if (!verified.ok) {
      if (verified.reason === 'not-allowed' && denied !== undefined) {
        record('not-allowed');
        return { type: APP_MESSAGE_ANSWER_TYPE, id: id ?? '?', status: 'not-allowed', cause: denied.cause, fix: denied.fix };
      }
      return this.refuse(session, id, verified.reason, verified.message);
    }
    const handler = app.handlers.get(verified.topic);
    if (handler === undefined) {
      record('no-handler');
      const known = app.handlers.topics();
      return { type: 'refused', id: verified.id, reason: 'no-handler', message: `this machine has no handler for the topic ${verified.topic} (handlers here: ${known.length > 0 ? known.join(', ') : 'none'}): the message was not recorded and is not acknowledged, the sender keeps it. The tool that handles this topic must be installed or updated on this machine (\`machine cli update\`)` };
    }
    let handlerError: Error | undefined;
    let outcome;
    try {
      outcome = await app.dedupe.consume(verified.id, verified.notAfter, async () => {
        try {
          await handler({ id: verified.id, origin: verified.origin, topic: verified.topic, issuedAt: verified.issuedAt, notAfter: verified.notAfter, payload: verified.payload });
        } catch (e) {
          handlerError = e as Error;
          throw e;
        }
      });
    } catch (e) {
      const text = safe((e as Error).message, 400);
      if (handlerError !== undefined) {
        record('handler-failed');
        return { type: 'refused', id: verified.id, reason: 'handler-failed', message: `the handler of the topic ${verified.topic} failed (${text}): the message is not acknowledged and its id is released, the sender's retry runs the handler again` };
      }
      this.problem(`app-message: ${(e as Error).message}`);
      record('dedupe-unavailable');
      return { type: 'refused', id: verified.id, reason: 'dedupe-unavailable', message: `this machine cannot record handled messages, so it handled nothing and acknowledges nothing: ${text}` };
    }
    record(outcome.outcome);
    if (outcome.outcome === 'in-doubt') {
      return {
        type: APP_MESSAGE_ANSWER_TYPE,
        id: verified.id,
        status: 'in-doubt',
        message: `this machine recorded message ${verified.id} but never finished handling it (the daemon stopped in the middle, or the handler never returned): it will NOT run it again and does not acknowledge it. The owner of this machine sees it with \`machine status\` and decides; the message stays in your outbox until it expires.`,
      };
    }
    const ack = signAppMessageAck({ messageId: verified.id, origin: verified.origin, by: deps.self.uuid, at: now }, deps.self.identity.privateKeyPkcs8);
    return { type: APP_MESSAGE_ANSWER_TYPE, id: verified.id, status: outcome.outcome === 'handled' ? 'handled' : 'duplicate', ack };
  }

  private readonly listLimiter = new PeerRateLimiter(MAX_REQUESTS_LISTS_PER_MINUTE, 'requests-list-rate-limited', () => this.deps.now(), (e) => this.recordQuiet(e));

  /** The gates of a `requests-list` request: admin signature, target, connection, start time, replay, rate, audit, then the read. */
  private requestsList(session: PeerSession, message: unknown, requests: RequestsListDeps): ServiceAnswer {
    const now = this.deps.now();
    const request = (message as { request?: unknown }).request;
    const claimedId = (request as { body?: { id?: unknown } } | null)?.body?.id;
    const id = typeof claimedId === 'string' ? claimedId : undefined;
    const adminPublicKey = requests.adminPublicKey();
    if (adminPublicKey === undefined) {
      return this.refuse(session, id, 'no-admin', 'this machine has no admin key pinned: it cannot tell who may list its requests');
    }
    const verified = verifyRequestsList(request, { adminPublicKey, selfUuid: this.deps.self.uuid, peerUuid: session.peerId, now });
    if (!verified.ok) {
      return this.refuse(session, id, verified.reason, verified.message);
    }
    const { body } = verified;
    if (body.issuedAt < this.startedAt) {
      return this.refuse(session, body.id, 'predates-start', 'request refused: it was issued before this machine\'s daemon started; send it again');
    }
    const fresh = this.replay.accept(session.peerId, body.nonce, body.expiresAt, now);
    if (!fresh.ok) {
      return this.refuse(session, body.id, fresh.reason, fresh.message);
    }
    if (this.listLimiter.hit(session.peerId)) {
      return this.refuse(session, body.id, 'rate-limited', `too many requests lists from this peer (limit ${MAX_REQUESTS_LISTS_PER_MINUTE} per minute): retry in a minute`);
    }
    // No audit, no disclosure: the exchange is recorded BEFORE the log is read. The commands are not recorded here (they are already in the log).
    try {
      this.recordStrict({ event: 'requests-list', source: session.peerId, id: body.id, limit: body.limit });
    } catch (e) {
      this.problem(`cannot write the audit log (${(e as Error).message}): the requests list is refused until it works again`);
      return this.refuse(session, body.id, 'audit-unavailable', 'this machine cannot write its audit log; nothing was sent. Fix the disk or permissions of the machine\'s audit log');
    }
    return buildRequestsListAnswer({ id: body.id, now, ...requests.list(body.limit), ...this.setsForAdmin(now) }, (this.deps.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES) - 1024);
  }

  private readonly policyReadLimiter = new PeerRateLimiter(MAX_POLICY_READS_PER_MINUTE, 'policy-read-rate-limited', () => this.deps.now(), (e) => this.recordQuiet(e));
  /** The later pages of one read of the restrictions (cursor above 0): a full store of 256 ops is several pages, so they do not draw on the limit of the reads. */
  private readonly policyReadPageLimiter = new PeerRateLimiter(MAX_POLICY_READ_PAGES_PER_MINUTE, 'policy-read-page-rate-limited', () => this.deps.now(), (e) => this.recordQuiet(e));

  /** The gates of a `policy-read` request, in the order of `requests-list`: admin signature, target, connection, start time, replay, rate, audit, then the read. */
  private policyRead(session: PeerSession, message: unknown, policyRead: PolicyReadDeps): ServiceAnswer {
    const now = this.deps.now();
    const request = (message as { request?: unknown }).request;
    const claimedId = (request as { body?: { id?: unknown } } | null)?.body?.id;
    const id = typeof claimedId === 'string' ? claimedId : undefined;
    const adminPublicKey = policyRead.adminPublicKey();
    if (adminPublicKey === undefined) {
      return this.refuse(session, id, 'no-admin', 'this machine has no admin key pinned: it cannot tell who may read its policy');
    }
    const verified = verifyPolicyRead(request, { adminPublicKey, selfUuid: this.deps.self.uuid, peerUuid: session.peerId, now });
    if (!verified.ok) {
      return this.refuse(session, id, verified.reason, verified.message);
    }
    const { body } = verified;
    if (body.issuedAt < this.startedAt) {
      return this.refuse(session, body.id, 'predates-start', 'request refused: it was issued before this machine\'s daemon started; send it again');
    }
    const fresh = this.replay.accept(session.peerId, body.nonce, body.expiresAt, now);
    if (!fresh.ok) {
      return this.refuse(session, body.id, fresh.reason, fresh.message);
    }
    const ops = body.v === 2;
    if (ops && policyRead.readOps === undefined) {
      return this.refuse(session, body.id, 'ops-read-unavailable', `${this.deps.self.name} does not serve the restrictions read: read its policy without them, or update the daemon of that machine (machine cli update)`);
    }
    const page = ops && (body.cursor ?? 0) > 0;
    if (page) {
      if (this.policyReadPageLimiter.hit(session.peerId)) {
        return this.refuse(session, body.id, 'rate-limited', `too many policy read pages from this peer (limit ${MAX_POLICY_READ_PAGES_PER_MINUTE} per minute): retry in a minute`);
      }
    } else if (this.policyReadLimiter.hit(session.peerId)) {
      return this.refuse(session, body.id, 'rate-limited', `too many policy reads from this peer (limit ${MAX_POLICY_READS_PER_MINUTE} per minute): retry in a minute`);
    }
    // No audit, no disclosure: the exchange is recorded BEFORE the policy is read. The allow list itself is not copied in the log.
    try {
      this.recordStrict({ event: 'policy-read', source: session.peerId, id: body.id, ...(ops ? { ops: true, cursor: body.cursor ?? 0 } : {}) });
    } catch (e) {
      this.problem(`cannot write the audit log (${(e as Error).message}): policy reads are refused until it works again`);
      return this.refuse(session, body.id, 'audit-unavailable', 'this machine cannot write its audit log; nothing was sent. Fix the disk or permissions of the machine\'s audit log');
    }
    const maxBytes = (this.deps.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES) - 1024;
    try {
      if (ops && policyRead.readOps !== undefined) {
        const source = policyRead.readOps();
        if (source.kind === 'plain') {
          return buildPolicyReadAnswer({ id: body.id, now, ...source.line }, maxBytes);
        }
        if (source.kind === 'unusable') {
          const { kind: _kind, ...rest } = source;
          this.problem(`policy store ${source.state}: ${safe(source.message, 400)}`);
          return buildPolicyReadUnusable({ id: body.id, now, mode: 'admin', ...rest }, maxBytes);
        }
        return buildPolicyReadPage({ id: body.id, now, maxBytes, line: source.line, ops: source.ops, cursor: body.cursor ?? 0 });
      }
      const data = policyRead.read();
      const kept = (message as { wantKept?: unknown }).wantKept === true && data.document !== undefined ? policyRead.keptByWrites?.(data.document.body) : undefined;
      return buildPolicyReadAnswer({ id: body.id, now, ...data, ...(kept === undefined ? {} : { keptByWrites: kept }) }, maxBytes);
    } catch (e) {
      const text = safe((e as Error).message, 400);
      this.problem(`cannot read the policy for a policy-read (${text})`);
      return this.refuse(session, body.id, 'policy-store-inconsistent', `${this.deps.self.name} cannot read its own policy: ${text}`);
    }
  }

  private readonly opStatusLimiter = new PeerRateLimiter(MAX_OP_STATUS_PER_MINUTE, 'op-status-rate-limited', () => this.deps.now(), (e) => this.recordQuiet(e));

  /**
   * `op-status` (policy-deltas-candidate.md 3.2): unsigned and DISPLAY ONLY. The connection is authenticated and the op id (128 random bits) is the capability: the
   * answer holds nothing but the state of the ids the sender names. Gates, in the order of `requests-peek`: rate, shape, replay, audit, then the read.
   */
  private opStatus(session: PeerSession, message: unknown, opStatus: OpStatusDeps): ServiceAnswer {
    const now = this.deps.now();
    const claimedId = (message as { id?: unknown }).id;
    const id = typeof claimedId === 'string' ? claimedId : undefined;
    if (this.opStatusLimiter.hit(session.peerId)) {
      return this.refuse(session, id, 'rate-limited', `too many op-status questions from this peer (limit ${MAX_OP_STATUS_PER_MINUTE} per minute): retry in a minute`);
    }
    const parsed = parseOpStatusRequest(message);
    if (!parsed.ok) {
      return this.refuse(session, id, 'bad-op-status', `${parsed.message}: the peer runs an incompatible version`);
    }
    const { request } = parsed;
    const fresh = this.replay.accept(session.peerId, `op-status:${request.id}`, now + REQUESTS_LIST_MAX_LIFETIME_SECONDS, now);
    if (!fresh.ok) {
      return this.refuse(session, request.id, fresh.reason, fresh.message);
    }
    // The ids are the sender's own capability: the log counts them, it never copies them.
    try {
      this.recordStrict({ event: 'op-status', source: session.peerId, id: request.id, count: request.ids.length });
    } catch (e) {
      this.problem(`cannot write the audit log (${(e as Error).message}): op-status is refused until it works again`);
      return this.refuse(session, request.id, 'audit-unavailable', 'this machine cannot write its audit log; nothing was sent. Fix the disk or permissions of the machine\'s audit log');
    }
    let view: OpStatusView;
    try {
      view = opStatus.read();
    } catch (e) {
      const text = safe((e as Error).message, 400);
      this.problem(`cannot read the restriction status for an op-status (${text})`);
      return this.refuse(session, request.id, 'op-status-unreadable', `${this.deps.self.name} cannot read its policy store: ${text}`);
    }
    // writes: this build admits format 2 ops (allow writes): the sender learns it from this answer (D-237-1).
    return buildOpStatusAnswer({ id: request.id, now, opsLevel: POLICY_OP_LEVEL, view, ids: request.ids, writes: true });
  }

  private readonly peekLimiter =new PeerRateLimiter(MAX_REQUESTS_PEEKS_PER_MINUTE, 'requests-peek-rate-limited', () => this.deps.now(), (e) => this.recordQuiet(e));

  /**
   * `requests-peek` (D-requests-peek): the same read as `requests-list` for a machine of the admin-signed notice-recipients list, WITHOUT the admin key. Read-only.
   * Gates, in this order: rate (a flood costs one counter), shape, the recipient list, replay, audit, then the read. Allow and Deny keep their own gates.
   */
  private requestsPeek(session: PeerSession, message: unknown, requests: RequestsListDeps, recipients: () => string[] | undefined): ServiceAnswer {
    const now = this.deps.now();
    const claimedId = (message as { id?: unknown }).id;
    const id = typeof claimedId === 'string' ? claimedId : undefined;
    if (this.peekLimiter.hit(session.peerId)) {
      return this.refuse(session, id, 'rate-limited', `too many requests peeks from this peer (limit ${MAX_REQUESTS_PEEKS_PER_MINUTE} per minute): retry in a minute`);
    }
    const parsed = parseRequestsPeek(message);
    if (!parsed.ok) {
      return this.refuse(session, id, 'bad-requests-peek', `${parsed.message}: the peer runs an incompatible version`);
    }
    const { peek } = parsed;
    const allowed = authorizeRequestsPeek({ selfName: this.deps.self.name, peer: session.peerId, peerName: this.nameOf(session), recipients });
    if (!allowed.ok) {
      if (allowed.reason === 'recipients-unreadable') {
        this.problem(`cannot read the notice recipients (${allowed.message}): requests peeks are refused until it is fixed`);
      }
      return this.refuse(session, peek.id, allowed.reason, allowed.message);
    }
    // The nonce of a signed frame does not exist here: the id plays it, and the connection is already authenticated.
    const fresh = this.replay.accept(session.peerId, `peek:${peek.id}`, now + REQUESTS_LIST_MAX_LIFETIME_SECONDS, now);
    if (!fresh.ok) {
      return this.refuse(session, peek.id, fresh.reason, fresh.message);
    }
    // No audit, no disclosure: the exchange is recorded BEFORE the log is read.
    try {
      this.recordStrict({ event: 'requests-peek', source: session.peerId, id: peek.id, limit: peek.limit });
    } catch (e) {
      this.problem(`cannot write the audit log (${(e as Error).message}): requests peeks are refused until it works again`);
      return this.refuse(session, peek.id, 'audit-unavailable', 'this machine cannot write its audit log; nothing was sent. Fix the disk or permissions of the machine\'s audit log');
    }
    let data: Omit<RequestsListData, 'id' | 'now'>;
    try {
      data = requests.list(peek.limit);
    } catch (e) {
      this.problem(`cannot list the requests for a peek (${(e as Error).message})`);
      return this.refuse(session, peek.id, 'cannot-list', `${this.deps.self.name} cannot read its requests: ${safe((e as Error).message, 400)}`);
    }
    return buildRequestsListAnswer({ id: peek.id, now, ...data, ...this.setsForAdmin(now) }, (this.deps.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES) - 1024);
  }

  private setsListFailed = false;

  /**
   * The sets that wait for the owner, for the admin machine (allow-set-request.md): the stored manifests as they are, whole or not at all. A file that cannot be read
   * never hides the rest of the list: the answer says so (`setsError`, with the file and the fix) and the daemon log tells it once.
   */
  private setsForAdmin(now: number): { sets?: AllowSetView[]; setsTotal?: number; setsError?: string } {
    const sets = this.deps.allowSets;
    if (sets === undefined) {
      return {};
    }
    try {
      const data = sets.store.transact((d) => ({ data: d, changed: false, result: d }));
      const { views, total } = openSetViews(data, { policy: this.deps.policy(), peer: '', now, usage: (key) => this.deps.usage.count(key), ...(this.deps.platform !== undefined ? { platform: this.deps.platform } : {}) }, REQUESTS_LIST_MAX_SETS);
      this.setsListFailed = false;
      return views.length === 0 ? {} : { sets: views, setsTotal: total };
    } catch (e) {
      if (!this.setsListFailed) {
        this.setsListFailed = true;
        this.problem(`cannot read the allow sets for the admin (${(e as Error).message})`);
      }
      return { setsError: safe((e as Error).message, 400) };
    }
  }

  /**
   * Keep a refused request open until its owner decides (hold-for-approval.md). Returns the decision of the SAME `authorize` as a fresh
   * request once an entry signed under hard rule 4 matches, or the final refusal. The caller sends nothing meanwhile: the pending read of
   * the session tells a disconnect, and is handed back to the serve loop afterwards.
   */
  private async hold(session: PeerSession, carrier: Carrier, request: { id: string; shell: string; command: string; ask?: CallerAsk; input?: Uint8Array; inputDecl?: InputDeclaration }, waitSeconds: number, holds: HoldDeps, check: () => Step, first: Extract<Step, { ok: false }>): Promise<HoldOutcome> {
    const { deps } = this;
    const { table } = holds;
    const { id, shell, command, ask } = request;
    const { renewal } = first;
    // What the audit log and the notices may say of the payload: its size and hash (R4). The bytes live in the hold table and nowhere else.
    const inputLog: Record<string, Json> = request.input !== undefined ? { input: { ...inputDigest(request.input) } } : {};
    // Same rule as the refusals of `handleRun`: the declaration of the caller rides with the size and hash (MACH-146), so a refusal of a held request keeps it.
    const declLog: Record<string, Json> = request.input !== undefined && request.inputDecl !== undefined ? { inputDecl: request.inputDecl as unknown as Json } : {};
    const admitted = table.admit({ id, peer: session.peerId, shell, command, now: deps.now(), requestedSeconds: waitSeconds, capSeconds: holds.capSeconds ?? DEFAULT_TARGET_WAIT_CAP_SECONDS, ...(renewal !== undefined ? { renewal } : {}), ...(ask !== undefined ? { ask } : {}), ...(request.input !== undefined ? { input: request.input } : {}), ...(request.inputDecl !== undefined ? { inputDecl: request.inputDecl } : {}) });
    if (!admitted.ok) {
      return { kind: 'answer', answer: this.refuse(session, id, admitted.reason, admitted.message, { shell, command, ...inputLog, ...declLog }) };
    }
    const { hold } = admitted;
    if (!this.startMarked) {
      this.startMarked = true;
      this.recordQuiet({ event: 'daemon-started' });
    }
    const info: HeldInfo = { waitSeconds: hold.waitSeconds, requestedSeconds: hold.requestedSeconds, capped: hold.capped };
    // No audit, no hold: `machine requests` lists the waiting requests from this entry.
    try {
      this.recordStrict({ event: 'held', source: session.peerId, id, shell, command, deadline: hold.deadline, waitSeconds: hold.waitSeconds, requestedSeconds: hold.requestedSeconds, capped: hold.capped, ...(renewal !== undefined ? { renewal: renewal as unknown as Json } : {}), ...(ask !== undefined ? { ask: ask as unknown as Json } : {}), ...inputLog, ...(request.inputDecl !== undefined ? { inputDecl: request.inputDecl as unknown as Json } : {}) });
    } catch (e) {
      table.end(id);
      this.problem(`cannot write the audit log (${(e as Error).message}): requests are not held until it works again`);
      return { kind: 'answer', answer: this.refuse(session, id, 'audit-unavailable', `this machine cannot write its audit log (${(e as Error).message}); the request was not held. Fix the disk or permissions of the machine's audit log`) };
    }
    this.holdChanged(holds);
    // Best effort and never awaited: the recipients are told once the request is safely held.
    this.notify((n) => n.held({ id, peer: session.peerId, peerName: this.nameOf(session), shell: shell as Shell, command, deadline: hold.deadline, ...(renewal !== undefined ? { renewal } : {}), ...(ask !== undefined ? { ask } : {}), ...(request.inputDecl !== undefined ? { inputDecl: request.inputDecl } : {}) }));
    // The page and the recipients are told by `announce`. For an Allow it is the caller of the run that calls it, once the command started (or could not): "released" is only true then.
    const announce: Announce = (outcome, failure) => {
      this.notify((n) => n.ended(id, outcome, failure));
      this.publish({ name: 'machine.request.decided', payload: { machine: deps.self.uuid, peer: session.peerId, id, decision: outcome, version: null, at: isoAt(deps.now()) } });
      try {
        holds.onEnded?.(id, outcome, failure);
      } catch (e) {
        this.problem(`cannot record how a hold ended (${(e as Error).message}); the request itself is not affected`);
      }
    };
    const finish = (outcome: string, extra: Record<string, Json> = {}, announced = true, failure?: HoldFailure): void => {
      table.end(id);
      this.holdChanged(holds);
      this.recordQuiet({ event: 'hold-ended', source: session.peerId, id, shell, command, outcome, ...inputLog, ...extra });
      if (announced) {
        announce(outcome as NoticeOutcome, failure);
      }
    };
    const refusal = (reason: string, text: string, allowedShells?: string[], detail: Record<string, Json> = {}): HoldOutcome => ({
      kind: 'answer',
      answer: { ...this.refuse(session, id, reason, text, { shell, command, ...inputLog, ...declLog, ...detail }, allowedShells), held: info } as PeerAnswer,
    });

    let watch: Promise<Watched> = Promise.resolve({ kind: 'closed', error: new Error('unused') });
    let settled: Watched | undefined;
    const arm = (): void => {
      const mine = watchNext(session);
      watch = mine;
      settled = undefined;
      void mine.then((w) => {
        if (watch === mine) {
          settled = w;
        }
      });
    };
    arm();
    const pollMs = holds.pollMs ?? DEFAULT_HOLD_POLL_MS;
    try {
      for (;;) {
        let timer: NodeJS.Timeout | undefined;
        // A document that was just installed (deliver-document) ends the wait of this round: the policy is looked at now, not at the next poll.
        let wake: () => void = () => undefined;
        const woken = new Promise<void>((resolve) => {
          wake = resolve;
          this.wakers.add(resolve);
        });
        await Promise.race([watch, woken, new Promise<void>((resolve) => (timer = setTimeout(resolve, pollMs)))]);
        this.wakers.delete(wake);
        clearTimeout(timer);
        const seen = settled as Watched | undefined;
        if (seen?.kind === 'closed') {
          // Why, in the audit line: the daemon was stopping (a restart cuts every hold, memory only), or the read error of the connection (the caller left, the network broke, a timeout).
          finish('disconnected', { closedBy: this.stoppingFor !== undefined ? `the daemon was stopping (${this.stoppingFor})` : getErrorMessage(seen.error).slice(0, 200) });
          return { kind: 'dropped' };
        }
        if (seen?.kind === 'message') {
          // A caller that holds a request sends nothing else: refuse the stray message, keep the hold.
          arm();
          const stray = this.refuse(session, undefined, 'unexpected-message', 'a request waiting for approval accepts no other message on this connection: open another connection for another request');
          try {
            session.send(stray);
          } catch {
            // The connection is going away: the next read tells.
          }
        }
        if (!deps.directory.lookup(session.peerPublicKey)) {
          const revokedText = 'this machine no longer trusts you: your registration was revoked or removed; nothing was run';
          finish('revoked', {}, true, { reason: 'peer-revoked', message: revokedText });
          return refusal('peer-revoked', revokedText);
        }
        const verdict = table.check(id, deps.now());
        if (verdict.state === 'denied') {
          finish('denied', verdict.reason !== undefined ? { note: verdict.reason } : {});
          // The caller prints `refused by <machine>: denied: <message>`; the owner's text is also kept in the refused audit line (`note`) for `machine log`.
          return refusal('denied', deniedMessage(verdict.reason), undefined, verdict.reason !== undefined ? { note: verdict.reason } : {});
        }
        const again = check();
        if (again.ok) {
          finish('allowed', {}, false);
          return { kind: 'decision', decision: again.decision, announce };
        }
        if (!HOLDABLE_REASONS.includes(again.reason)) {
          // An invalid request: refused as for a fresh request. The recipients (the page) are told the reason and its fix, not only "refused".
          // An alias removed during the wait: the request WAS held, so the fresh-request sentence "Nothing was held" would be false.
          // The sentence of authorize ends with NOTHING_WAS_HELD: a changed wording must fail loudly here, never leave a false sentence.
          if (again.reason === 'unknown-alias' && !again.message.endsWith(NOTHING_WAS_HELD)) {
            throw new Error(`authorize wording changed: the unknown-alias message no longer ends with ${JSON.stringify(NOTHING_WAS_HELD)}`);
          }
          const message = again.reason === 'unknown-alias' ? `${again.message.slice(0, -NOTHING_WAS_HELD.length)}. The request was held and ended when this alias was removed from the policy; nothing ran` : again.message;
          finish('refused', { reason: again.reason }, true, { reason: again.reason, message });
          // A block installed during the wait: the audit line of the refusal names the entry and the words of the admin, as for a fresh request.
          const blocked: Record<string, Json> = again.reason === 'deny-listed' ? { entry: again.logged.entry as Json, ...(again.logged.note !== undefined ? { note: again.logged.note } : {}) } : {};
          return refusal(again.reason, message, again.allowedShells, blocked);
        }
        // A policy installed during the wait lists the command under ANOTHER shell: the caller used the wrong one, no Allow of this shell is coming. Answered at once, as for a fresh request (the message names the shell).
        if (again.allowedShells !== undefined && again.allowedShells.length > 0) {
          finish('refused', { reason: again.reason }, true, { reason: again.reason, message: again.message });
          return refusal(again.reason, again.message, again.allowedShells);
        }
        if (verdict.state === 'deadline') {
          // The cause at the deadline is the one the caller would get now: a command that was not listed and whose entry was since signed used up says so.
          const deadlineText = `${again.reason === first.reason ? first.message : again.message} (${waitedText(hold.waitSeconds, hold.capped, hold.requestedSeconds)})`;
          finish('deadline', {}, true, { reason: again.reason, message: deadlineText });
          return refusal(again.reason, deadlineText);
        }
      }
    } finally {
      // Whatever ended the hold, the read it left pending belongs to the serve loop now.
      if (table.get(id) !== undefined) {
        table.end(id);
      }
      carrier.watch = watch;
    }
  }

  /** The rounds of the holds that are waiting for their next poll. */
  private readonly wakers = new Set<() => void>();

  /** Every hold looks at its policy now. */
  private wakeHolds(): void {
    for (const wake of [...this.wakers]) {
      wake();
    }
  }

  private holdChanged(holds: HoldDeps): void {
    try {
      holds.onChange?.();
    } catch (e) {
      this.problem(`cannot tell the inbox loop that a hold changed (${(e as Error).message}); the request itself is not affected`);
    }
  }

  /** The name of the machine authenticated on this session, as the directory of this machine knows it. */
  private nameOf(session: PeerSession): string {
    return this.deps.directory.lookup(session.peerPublicKey)?.name ?? session.peerId.slice(0, 8);
  }

  /** A call into the notifier: whatever it does, the request goes on. */
  private notify(action: (notifier: RequestNotifier) => void): void {
    const { notifier } = this.deps;
    if (notifier === undefined) {
      return;
    }
    try {
      action(notifier);
    } catch (e) {
      this.problem(`cannot send a request notice (${(e as Error).message}); the request itself is not affected`);
    }
  }

  /** Notice frames per sender in the last minute, and the frames dropped since the limit was hit. */
  private readonly noticeTimes = new Map<string, number[]>();
  private readonly noticeDrops = new Map<string, number>();
  private noticeStoreFailed = false;

  private noticeRateLimited(peerId: string): boolean {
    const now = this.deps.now();
    const recent = (this.noticeTimes.get(peerId) ?? []).filter((t) => now - t < 60);
    if (recent.length >= MAX_NOTICES_PER_MINUTE) {
      this.noticeTimes.set(peerId, recent);
      const dropped = (this.noticeDrops.get(peerId) ?? 0) + 1;
      this.noticeDrops.set(peerId, dropped);
      if (dropped === 1) {
        this.recordQuiet({ event: 'request-notice-rate-limited', source: peerId, limit: MAX_NOTICES_PER_MINUTE, dropped });
      }
      return true;
    }
    const dropped = this.noticeDrops.get(peerId);
    if (dropped !== undefined) {
      this.noticeDrops.delete(peerId);
      // The count of the minute that ended, reported once (the first drop already wrote its own line).
      if (dropped > 1) {
        this.recordQuiet({ event: 'request-notice-rate-limited', source: peerId, limit: MAX_NOTICES_PER_MINUTE, dropped });
      }
    }
    recent.push(now);
    this.noticeTimes.set(peerId, recent);
    return false;
  }

  /**
   * `allow-set-notice` (allow-set-request.md): the summary of a set a peer holds for its owner. Information only: nothing is stored here (the entries travel in the
   * admin-signed `requests-list` answer), nothing runs, no policy changes. Acknowledged and audited, so the sender stops reporting it undelivered.
   */
  private allowSetNoticeFrame(session: PeerSession, message: unknown): ServiceAnswer {
    const parsed = parseAllowSetNotice(message);
    if (!parsed.ok) {
      return this.refuse(session, undefined, 'bad-notice', `${parsed.message}: the peer runs an incompatible version`);
    }
    const { notice } = parsed;
    if (this.noticeRateLimited(session.peerId)) {
      return { type: 'refused', id: notice.id, reason: 'rate-limited', message: `too many request notices from this machine (limit ${MAX_NOTICES_PER_MINUTE} per minute): the notice was dropped` };
    }
    if (this.deps.directory.lookup(session.peerPublicKey) === undefined) {
      return this.refuse(session, undefined, 'peer-revoked', 'this machine no longer trusts you: your registration was revoked or removed');
    }
    this.recordQuiet({ event: 'allow-set-notice', source: session.peerId, setId: notice.id, count: notice.count });
    return { type: 'notice-ack', id: notice.id };
  }

  /** `request-notice` and `request-notice-end`: information from a trusted peer, stored for `machine requests`. Never changes a policy, never runs anything. */
  private noticeFrame(session: PeerSession, message: unknown, notices: NoticeStoreDeps): ServiceAnswer {
    const now = this.deps.now();
    const isEnd = (message as { type?: unknown }).type === 'request-notice-end';
    const end = isEnd ? parseRequestNoticeEnd(message) : undefined;
    const start = isEnd ? undefined : parseRequestNotice(message);
    const problem = end?.ok === false ? end.message : start?.ok === false ? start.message : undefined;
    if (problem !== undefined) {
      return this.refuse(session, undefined, 'bad-notice', `${problem}: the peer runs an incompatible version`);
    }
    const id = end?.ok === true ? end.end.id : (start as { ok: true; notice: { id: string } }).notice.id;
    if (this.noticeRateLimited(session.peerId)) {
      // No `refused` audit line per dropped frame: the minute has its own line (noticeRateLimited).
      return { type: 'refused', id, reason: 'rate-limited', message: `too many request notices from this machine (limit ${MAX_NOTICES_PER_MINUTE} per minute): the notice was dropped` };
    }
    const sender = this.deps.directory.lookup(session.peerPublicKey);
    if (sender === undefined) {
      return this.refuse(session, undefined, 'peer-revoked', 'this machine no longer trusts you: your registration was revoked or removed');
    }
    try {
      if (end?.ok === true) {
        notices.end(session.peerId, id, now, end.end.outcome, end.end.reason !== undefined && end.end.message !== undefined ? { reason: end.end.reason, message: end.end.message } : undefined);
      } else {
        const { type: _type, ...notice } = (start as { ok: true; notice: { type: string } & Omit<StoredNotice, 'machine' | 'machineName' | 'receivedAt'> }).notice;
        // The label is the machine authenticated on this connection, never a name inside the frame.
        notices.record({ ...notice, machine: session.peerId, machineName: sender.name, receivedAt: now }, now);
      }
    } catch (e) {
      if (!this.noticeStoreFailed) {
        this.noticeStoreFailed = true;
        this.problem(`cannot store the request notices of other machines (${(e as Error).message})`);
        this.recordQuiet({ event: 'request-notice-store-failed', source: session.peerId, error: (e as Error).message.slice(0, 300) });
      }
      return { type: 'refused', id, reason: 'notice-store-unavailable', message: 'this machine cannot store request notices (its notices file is damaged): its owner deletes <configDir>/notices.json; nothing else is affected' };
    }
    this.noticeStoreFailed = false;
    if (end?.ok === true) {
      this.recordQuiet({ event: 'request-notice-end', source: session.peerId, id, outcome: end.end.outcome });
    } else {
      this.recordQuiet({ event: 'request-notice', source: session.peerId, id, state: (start as { ok: true; notice: { state: string } }).notice.state });
    }
    return { type: 'notice-ack', id };
  }

  /**
   * `request-deny` (decision 85): refuses a held request for a machine of the notice-recipients list. The sender is the machine authenticated on
   * this connection, never a name in the frame. Restricting only (hard rule 4): no signature; who denied is audited BEFORE the hold is refused.
   */
  private denyFrame(session: PeerSession, message: unknown, remote: RemoteDenyDeps, holds: HoldDeps | undefined): ServiceAnswer {
    const parsed = parseRequestDeny(message);
    if (!parsed.ok) {
      return this.refuse(session, undefined, 'bad-deny', `${parsed.message}: the peer runs an incompatible version`);
    }
    const { id, reason } = parsed.deny;
    const name = this.deps.self.name;
    const manual = `run \`machine requests --deny <id>\` ON ${name}`;
    let recipients: string[] | undefined;
    try {
      recipients = remote.recipients();
    } catch (e) {
      this.problem(`cannot read the notice recipients (${(e as Error).message}): remote denials are refused until it is fixed`);
      return this.refuse(session, undefined, 'recipients-unreadable', `${name} cannot read its notice-recipients list (${(e as Error).message}), so it cannot tell whether you may deny: fix that file on ${name} (see the message), or ${manual}`);
    }
    if (recipients === undefined) {
      return this.refuse(session, undefined, 'not-a-recipient', `${name} holds no notice-recipients list, so no machine may deny its requests remotely: run \`machine admin resend ${name}\` on the admin machine (then deny again), or ${manual}`);
    }
    if (!recipients.includes(session.peerId)) {
      return this.refuse(session, undefined, 'not-a-recipient', `${name} does not list you as a recipient of its request notices, so you may not deny its requests: ${notifyToFix(this.nameOf(session))}, or ${manual}`);
    }
    if (holds === undefined) {
      return this.refuse(session, undefined, 'not-held', `${name} does not hold requests (its daemon runs without hold support): nothing to deny`);
    }
    const matches = holds.table.list().filter((h) => h.id.startsWith(id));
    if (matches.length === 0) {
      return this.refuse(session, undefined, 'not-held', `no request is waiting on ${name} under the id "${id}": it may have been answered, expired or dropped already; \`machine requests ${name}\` lists what waits now`);
    }
    if (matches.length > 1) {
      return this.refuse(session, undefined, 'ambiguous', `"${id}" matches ${matches.length} waiting requests on ${name}: give more characters of the id`);
    }
    const hold = matches[0] as { id: string; shell: string; command: string };
    try {
      this.recordStrict({ event: 'request-denied-remotely', source: session.peerId, by: session.peerId, byName: this.nameOf(session), id: hold.id, shell: hold.shell, command: hold.command, ...(reason !== undefined ? { note: reason } : {}) });
    } catch (e) {
      this.problem(`cannot write the audit log (${(e as Error).message}): remote denials are refused until it works again`);
      return this.refuse(session, undefined, 'audit-unavailable', `${name} cannot write its audit log, so it does not record who denies: nothing was denied. Fix the disk or permissions of its audit log`);
    }
    const denied = holds.table.deny(hold.id, reason);
    if (!denied.ok) {
      return this.refuse(session, undefined, denied.reason === 'unknown' ? 'not-held' : denied.reason, denied.message);
    }
    return { type: 'deny-ack', id: hold.id };
  }

  private readonly allowSetLimiter = new PeerRateLimiter(MAX_ALLOW_SET_FRAMES_PER_MINUTE, 'allow-set-rate-limited', () => this.deps.now(), (e) => this.recordQuiet(e));
  private allowSetStoreFailed = false;

  /**
   * `allow-set-request` (submit or status) and `allow-set-withdraw` (allow-set-request.md). The caller asks for a SET of commands; the target stores it,
   * answers the state of every entry and tells the notice recipients once. A set GRANTS NOTHING: the policy is only read (hard rules 3 and 4). Order of the
   * gates: rate (before any parsing), size, shape and signature, start time, authenticated source, replay, then the decision of machine-core. A peer
   * sees and withdraws only its own sets; withdrawing is restricting, so it needs no admin signature.
   */
  private allowSetFrame(session: PeerSession, message: unknown, kind: 'allow-set-request' | 'allow-set-withdraw', sets: AllowSetDeps): ServiceAnswer {
    const now = this.deps.now();
    const signed = (message as { request?: unknown }).request;
    const claimedId = (signed as { body?: { id?: unknown } } | null)?.body?.id;
    const id = typeof claimedId === 'string' ? claimedId : undefined;
    // Before any parsing or signature check: a flood costs one counter. No `refused` audit line per dropped frame: the minute has its own.
    if (this.allowSetLimiter.hit(session.peerId)) {
      return { type: 'refused', ...(id ? { id } : {}), reason: 'rate-limited', message: `too many allow-set requests from this machine (limit ${MAX_ALLOW_SET_FRAMES_PER_MINUTE} per minute, \`--status\` polls count): nothing was stored; wait a minute, then send it again` };
    }
    let size: number;
    try {
      size = Buffer.byteLength(JSON.stringify(message));
    } catch {
      return this.refuse(session, id, 'bad-allow-set', 'the frame cannot be read: the peer runs an incompatible version');
    }
    if (size > MAX_ALLOW_SET_FRAME_BYTES) {
      return this.refuse(session, id, 'allow-set-too-large', `the frame is ${size} bytes, this machine reads at most ${MAX_ALLOW_SET_FRAME_BYTES} bytes (a manifest is at most 64 KiB, 50 entries): shorten the manifest`);
    }
    const extra = Object.keys(message as object).filter((key) => key !== 'type' && key !== 'request');
    if (extra.length > 0) {
      return this.refuse(session, id, 'bad-allow-set', `the frame has an unknown field "${safe(extra[0] as string, 40)}": the peer runs an incompatible version`);
    }
    const context = { sourcePublicKey: session.peerPublicKey, selfUuid: this.deps.self.uuid, now };
    const verified = kind === 'allow-set-request' ? verifyAllowSetRequest(signed, context) : verifyAllowSetWithdraw(signed, context);
    if (!verified.ok) {
      return this.refuse(session, id, verified.reason, verified.message);
    }
    const body = verified.body;
    // The replay cache lives in memory: a frame captured before a restart must not be accepted after it.
    if (body.issuedAt < this.startedAt) {
      return this.refuse(session, body.id, 'predates-start', 'request refused: it was issued before this machine\'s daemon started; send it again');
    }
    if (body.source !== session.peerId) {
      return this.refuse(session, body.id, 'source-mismatch', 'request refused: it claims to come from another machine than the one authenticated on this connection');
    }
    const fresh = this.replay.accept(body.source, body.nonce, body.expiresAt, now);
    if (!fresh.ok) {
      return this.refuse(session, body.id, fresh.reason, fresh.message);
    }
    const sender = this.deps.directory.lookup(session.peerPublicKey);
    if (sender === undefined) {
      return this.refuse(session, body.id, 'peer-revoked', 'this machine no longer trusts you: your registration was revoked or removed');
    }
    const ctx = { policy: this.deps.policy(), peer: session.peerId, now, usage: (key: string) => this.deps.usage.count(key), ...(this.deps.platform !== undefined ? { platform: this.deps.platform } : {}) };
    let decision: AllowSetDecision;
    let withdrawnNow: StoredAllowSet | undefined;
    try {
      ({ decision, withdrawnNow } = sets.store.transact((data) => {
        if (kind === 'allow-set-request') {
          const request = verified as Extract<ReturnType<typeof verifyAllowSetRequest>, { ok: true }>;
          const d = decideAllowSetRequest({ data, peer: { id: session.peerId, name: sender.name }, mode: request.body.mode, ttl: request.body.ttl, manifest: request.manifest, ...(request.body.why !== undefined ? { why: request.body.why } : {}), ctx, newId: randomUUID, requestId: body.id });
          return { data: d.data, changed: d.changed, result: { decision: d, withdrawnNow: undefined } };
        }
        const d = decideAllowSetWithdraw({ data, peer: session.peerId, setId: (body as { setId: string }).setId, ctx, requestId: body.id });
        const before = d.kind === 'ack' && d.set !== undefined ? data.sets.find((s) => s.id === d.set?.id) : undefined;
        const ended = d.kind === 'ack' && d.set?.closed?.state === 'withdrawn' && before !== undefined && before.closed === undefined ? d.set : undefined;
        return { data: d.data, changed: d.changed, result: { decision: d, withdrawnNow: ended } };
      }));
    } catch (e) {
      if (!this.allowSetStoreFailed) {
        this.allowSetStoreFailed = true;
        this.problem(`cannot store the allow sets of other machines (${(e as Error).message})`);
      }
      return this.refuse(session, body.id, 'allow-sets-unavailable', `this machine cannot keep allow sets: ${safe((e as Error).message, 400)}`);
    }
    this.allowSetStoreFailed = false;
    for (const set of decision.expired) {
      this.recordQuiet({ event: 'allow-set-ended', source: set.peer, setId: set.id, digest: shortDigest(set.digest), outcome: 'expired' });
    }
    if (withdrawnNow !== undefined) {
      this.recordQuiet({ event: 'allow-set-ended', source: session.peerId, setId: withdrawnNow.id, digest: shortDigest(withdrawnNow.digest), outcome: 'withdrawn' });
    }
    if (decision.kind === 'refused') {
      return this.refuse(session, body.id, decision.reason, decision.message);
    }
    const set = decision.set;
    if (decision.created && set !== undefined) {
      // The name and the why are display data of the caller: the audit line is JSON, they are never a command line.
      this.recordQuiet({ event: 'allow-set-requested', source: session.peerId, setId: set.id, digest: shortDigest(set.digest), count: decision.ack.entries.length, name: set.name, ...(set.why !== undefined ? { why: set.why } : {}) });
      this.notify((notifier) => notifier.allowSet?.({ id: set.id, digest: set.digest, name: set.name, count: decision.ack.entries.length, peer: session.peerId, peerName: sender.name, deadline: set.expiresAt }));
    }
    return decision.ack;
  }

  /**
   * `allow-set-resolve` (allow-set-request.md, slice 2): a machine of the notice-recipients list marks entries of a set declined, or ends the set (Deny, with the
   * owner's words). RESTRICTING only (hard rule 4): the policy is only read and no entry is ever added; who resolved is audited BEFORE the file changes.
   */
  private allowSetResolveFrame(session: PeerSession, message: unknown, sets: AllowSetDeps): ServiceAnswer {
    const now = this.deps.now();
    if (this.allowSetLimiter.hit(session.peerId)) {
      return { type: 'refused', reason: 'rate-limited', message: `too many allow-set frames from this machine (limit ${MAX_ALLOW_SET_FRAMES_PER_MINUTE} per minute): nothing was changed; wait a minute` };
    }
    const parsed = parseAllowSetResolve(message);
    if (!parsed.ok) {
      return this.refuse(session, undefined, 'bad-allow-set-resolve', `${parsed.message}: the peer runs an incompatible version`);
    }
    const name = this.deps.self.name;
    let recipients: string[] | undefined;
    try {
      recipients = sets.recipients?.();
    } catch (e) {
      this.problem(`cannot read the notice recipients (${(e as Error).message}): resolving sets is refused until it is fixed`);
      return this.refuse(session, undefined, 'recipients-unreadable', `${name} cannot read its notice-recipients list (${safe((e as Error).message, 300)}), so it cannot tell whether you may resolve a set: fix that file on ${name} (see the message)`);
    }
    if (recipients === undefined) {
      return this.refuse(session, undefined, 'not-a-recipient', `${name} holds no notice-recipients list, so no machine may resolve its sets: run \`machine admin resend ${name}\` on the admin machine after \`machine admin notify-to <machines>\`, then resolve again`);
    }
    if (!recipients.includes(session.peerId)) {
      return this.refuse(session, undefined, 'not-a-recipient', `${name} does not list you as a recipient of its request notices, so you may not resolve its sets: ${notifyToFix(this.nameOf(session))} (the policy you signed is not affected)`);
    }
    const { resolve } = parsed;
    const ctx = { policy: this.deps.policy(), peer: '', now, usage: (key: string) => this.deps.usage.count(key), ...(this.deps.platform !== undefined ? { platform: this.deps.platform } : {}) };
    let decision: AllowSetResolveDecision;
    let auditFailed: Error | undefined;
    try {
      decision = sets.store.transact((data) => {
        const d = decideAllowSetResolve({ data, setId: resolve.id, declined: resolve.declined, deny: resolve.deny, ...(resolve.reason !== undefined ? { reason: resolve.reason } : {}), ctx });
        if (d.kind === 'ack' && d.changed) {
          try {
            // Audited first: a resolve nobody can trace is not applied. Ids, names, counts and the owner's words only: never the text of an entry.
            this.recordStrict({ event: 'allow-set-resolved', source: session.peerId, by: session.peerId, byName: this.nameOf(session), setId: d.set.id, digest: shortDigest(d.set.digest), declined: d.set.declined ?? [], deny: resolve.deny, outcome: d.ack.state, ...(resolve.reason !== undefined ? { note: resolve.reason } : {}) });
          } catch (e) {
            auditFailed = e as Error;
            throw e;
          }
        }
        return { data: d.data, changed: d.changed, result: d };
      });
    } catch (e) {
      if (auditFailed !== undefined) {
        this.problem(`cannot write the audit log (${auditFailed.message}): resolving sets is refused until it works again`);
        return this.refuse(session, undefined, 'audit-unavailable', `${name} cannot write its audit log, so it does not record who resolves: nothing was changed. Fix the disk or permissions of its audit log`);
      }
      this.problem(`cannot store the allow sets of other machines (${(e as Error).message})`);
      return this.refuse(session, undefined, 'allow-sets-unavailable', `this machine cannot keep allow sets: ${safe((e as Error).message, 400)}`);
    }
    for (const set of decision.expired) {
      this.recordQuiet({ event: 'allow-set-ended', source: set.peer, setId: set.id, digest: shortDigest(set.digest), outcome: 'expired' });
    }
    if (decision.kind === 'refused') {
      return this.refuse(session, undefined, decision.reason, decision.message);
    }
    if (resolve.deny && decision.changed) {
      this.recordQuiet({ event: 'allow-set-ended', source: decision.set.peer, setId: decision.set.id, digest: shortDigest(decision.set.digest), outcome: 'denied', by: session.peerId, ...(resolve.reason !== undefined ? { note: resolve.reason } : {}) });
    }
    // The set left the open state through this call: the machine that holds it tells the queue (a resolve that changed nothing, or a set still open, is not a decision).
    if (decision.kind === 'ack' && decision.changed && decision.ack.state !== 'open') {
      this.publish({ name: 'machine.request.decided', payload: { machine: this.deps.self.uuid, peer: decision.set.peer, id: decision.set.id, decision: decision.ack.state, version: null, at: isoAt(now) } });
    }
    return decision.ack;
  }

  /** Tells the queue (MACH-289). The sink never throws; a sink that does is reported and the request is not affected. */
  private publish(event: MachineEvent): void {
    try {
      this.deps.events?.emit(event);
    } catch (e) {
      this.problem(`the event ${event.name} was not published (${(e as Error).message}); the request itself is not affected`);
    }
  }

  private readonly blobLimiter = new PeerRateLimiter(MAX_BLOB_GETS_PER_MINUTE, 'blob-get-rate-limited', () => this.deps.now(), (e) => this.recordQuiet(e));

  /** `blob-get` (attachments.md section 4): one request, one chunk. Every registered peer is a recipient of every attachment; the peer was re-checked for this frame. */
  private blobFrame(session: PeerSession, message: unknown, blobs: NonNullable<PeerServiceDeps['blobs']>): ServiceAnswer {
    if (this.blobLimiter.hit(session.peerId)) {
      return { type: 'refused', reason: 'rate-limited', message: `too many blob-get from this machine (limit ${MAX_BLOB_GETS_PER_MINUTE} per minute): try again in a minute` };
    }
    const get = parseBlobGet(message);
    if (get === undefined) {
      return this.refuse(session, undefined, 'bad-blob', 'expected { type: "blob-get", v: 1, sha256: 64 lowercase hex, offset }: the peer runs an incompatible version');
    }
    let chunk: ReturnType<typeof blobs.readChunk>;
    try {
      chunk = blobs.readChunk(get.sha256, get.offset, BLOB_CHUNK_BYTES);
    } catch (e) {
      // the cause names local paths: it stays in the log of this machine
      this.problem(`attachment ${get.sha256} could not be read for a peer (${(e as Error).message})`);
      return this.refuse(session, undefined, 'cannot-serve', 'this machine could not read its attachment store: see the log of its daemon');
    }
    if (chunk === undefined) {
      return { type: 'blob-absent', v: 1, sha256: get.sha256 };
    }
    if (get.offset + chunk.data.length === chunk.size) {
      this.recordQuiet({ event: 'attachment-served', source: session.peerId, sha256: get.sha256, size: chunk.size });
    }
    return { type: 'blob-chunk', v: 1, sha256: get.sha256, offset: get.offset, size: chunk.size, data: chunk.data.toString('base64') };
  }

  private readonly deliverLimiter = new PeerRateLimiter(MAX_DELIVERS_PER_MINUTE, 'document-delivery-rate-limited', () => this.deps.now(), (e) => this.recordQuiet(e));

  /** The refusal of a delivery: audited (never silent), with the cause and the fix for the sender. The document itself is never logged. */
  private refuseDelivery(session: PeerSession, reason: string, message: string, detail: Record<string, Json> = {}): ServiceAnswer {
    // This machine's own clock rides along (audit and answer): the sender measures the skew from it (decision 88).
    const now = this.deps.now();
    this.recordQuiet({ event: 'document-delivery-refused', source: session.peerId, reason, now, ...detail });
    return { type: 'refused', reason, message, peerNow: now };
  }

  /**
   * `deliver-document` (decision 86): the admin machine hands over the SAME sealed, admin-signed document it would put in the relay inbox. The sender needs no
   * authority (the document stands on the admin signature, checked by the shared applier against the pinned key, the addressee, the kind, the id and the
   * serial rules); it must be a trusted, non-revoked peer (checked for every message of the session), bounded and rate limited. Grants nothing by itself.
   */
  private deliverFrame(session: PeerSession, message: unknown, documents: DocumentDeliveryDeps): ServiceAnswer {
    if (this.deliverLimiter.hit(session.peerId)) {
      return { type: 'refused', reason: 'rate-limited', message: `too many documents from this machine (limit ${MAX_DELIVERS_PER_MINUTE} per minute): the document was not looked at; it is stored in the relay inbox instead, or send it again in a minute` };
    }
    const parsed = parseDeliverDocument(message);
    if (!parsed.ok) {
      return this.refuseDelivery(session, 'bad-deliver', `${parsed.message}: the peer runs an incompatible version`);
    }
    return this.applyDelivered(session, parsed.document, documents);
  }

  private readonly carryLimiter = new PeerRateLimiter(MAX_CARRY_PUTS_PER_MINUTE, 'carry-put-rate-limited', () => this.deps.now(), (e) => this.recordQuiet(e));

  /**
   * `carry-put` (peer-fallback.md Part 1, decision 174): a trusted peer hands over a sealed, admin-signed document. For another machine it is kept, bounded
   * (the carrier cannot open it, so it checks the envelope only); for THIS machine it goes to the shared applier. Success is silent (as `revocations`); every
   * refusal is answered with its cause and audited. Never grants anything: no right comes from a carrier (hard rule 4).
   */
  private carryPutFrame(session: PeerSession, message: unknown, sync: SyncState, carry: CarryDeps): ServiceAnswer | undefined {
    if (!sync.helloSeen) {
      return this.refuse(session, undefined, 'carry-before-hello', 'a carried document is accepted only after the hello of the session: the peer runs an incompatible version');
    }
    // Before any parsing or signature check: a flood costs one counter.
    if (this.carryLimiter.hit(session.peerId)) {
      return { type: 'refused', reason: 'rate-limited', message: `too many carried documents from this machine (limit ${MAX_CARRY_PUTS_PER_MINUTE} per minute): the document was not looked at; send it again in a minute` };
    }
    const parsed = parseCarryPut(message);
    if (!parsed.ok) {
      return this.refuse(session, undefined, 'bad-carry', `${parsed.message}: the peer runs an incompatible version`);
    }
    const adminPublicKey = carry.adminPublicKey();
    if (adminPublicKey === undefined) {
      return this.refuse(session, undefined, 'not-enrolled', 'this machine has not pinned an admin key yet, so it cannot verify any document: finish `machine join` there first');
    }
    const body = (parsed.document as { body?: { to?: unknown; id?: unknown } }).body;
    const to = body?.to;
    const claimedId = typeof body?.id === 'string' && CARRY_ID.test(body.id) ? body.id : undefined;
    // Every answer about a document that names a usable id is a `carry-stored` (the sender maps it per document); without an id it is a plain refusal.
    const stored = (status: 'stored' | 'duplicate'): ServiceAnswer => buildCarryStored({ id: claimedId as string, status });
    const refusedAs = (reason: string, text: string): ServiceAnswer => (claimedId === undefined ? this.refuse(session, undefined, reason, text) : buildCarryStored({ id: claimedId, status: 'refused', reason, message: text }));
    if (to === this.deps.self.uuid) {
      if (!this.deps.documents) {
        return this.refuse(session, undefined, 'carry-unsupported', 'this machine cannot apply documents: the document stays in the relay inbox');
      }
      const answer = this.applyDelivered(session, parsed.document, this.deps.documents);
      if (claimedId === undefined) {
        return answer.type === 'deliver-ack' ? this.refuse(session, undefined, 'bad-carry', 'the document carries no usable id') : answer;
      }
      if (answer.type === 'deliver-ack') {
        return stored(answer.outcome === 'installed' ? 'stored' : 'duplicate');
      }
      return answer.type === 'refused' ? refusedAs(answer.reason, answer.message) : answer;
    }
    const mode = carry.hold?.() ?? { hold: true as const };
    if (!mode.hold) {
      const text = `this machine keeps no documents for other machines (its owner switched carrying off): ${mode.fix}`;
      this.recordQuiet({ event: 'carry-put', source: session.peerId, id: claimedId ?? '?', outcome: 'refused', reason: 'not-a-carrier' });
      return refusedAs('not-a-carrier', text);
    }
    const swept = carry.store.sweep();
    const result = carry.store.put(parsed.document, { adminPublicKey, now: this.deps.now() });
    if (swept.expired > 0 || result.status === 'stored') {
      carry.onChanged?.();
    }
    if (result.status === 'refused') {
      this.recordQuiet({ event: 'refused', source: session.peerId, reason: result.reason });
      return refusedAs(result.reason, result.message);
    }
    this.recordQuiet({ event: 'carry-put', source: session.peerId, kind: result.kind, id: result.id, to: result.to, outcome: result.status });
    if (result.status === 'stored') {
      try {
        carry.onStored?.(result.to);
      } catch (e) {
        this.problem(`carry: the contact with ${result.to} could not be started (${(e as Error).message})`);
      }
    }
    return buildCarryStored({ id: result.id, status: result.status });
  }

  private readonly carryFrameLimiter = new PeerRateLimiter(MAX_CARRY_FRAMES_PER_MINUTE, 'carry-frame-rate-limited', () => this.deps.now(), (e) => this.recordQuiet(e));

  /**
   * `carry-have`, `carry-want`, `carry-ack` (carriers.md WP-8): the listener side of the hand-over. The dialer drives (it pushes with `deliver-document` and
   * `carry-put`, pulls with `carry-want`); this side answers. An ack changes the store only when it verifies against the registration held for its addressee.
   */
  private carryExchangeFrame(session: PeerSession, message: unknown, type: 'carry-have' | 'carry-want' | 'carry-ack', sync: SyncState, carry: CarryDeps): ServiceAnswer | undefined {
    if (!sync.helloSeen) {
      return this.refuse(session, undefined, 'carry-before-hello', `a ${type} is accepted only after the hello of the session: the peer runs an incompatible version`);
    }
    if (this.carryFrameLimiter.hit(session.peerId)) {
      return { type: 'refused', reason: 'rate-limited', message: `too many carry frames from this machine (limit ${MAX_CARRY_FRAMES_PER_MINUTE} per minute): nothing was looked at; try again in a minute` };
    }
    const bad = (text: string): ServiceAnswer => this.refuse(session, undefined, 'bad-carry', `${text}: the peer runs an incompatible version`);
    const applyAcks = (acks: readonly unknown[]): { dropped: number; remembered: number; ignored: number } => {
      const counts = { dropped: 0, remembered: 0, ignored: 0 };
      for (const ack of acks) {
        const r = carry.store.applyAck(ack, carry.identityKeyOf);
        if (r.status === 'dropped') {
          counts.dropped += 1;
        } else if (r.status === 'tombstoned') {
          counts.remembered += 1;
        } else if (r.reason !== 'duplicate') {
          counts.ignored += 1;
        }
      }
      if (counts.dropped + counts.remembered > 0) {
        carry.onChanged?.();
      }
      return counts;
    };
    if (type === 'carry-have') {
      const parsed = parseCarryHave(message);
      if (!parsed.ok) {
        return bad(parsed.message);
      }
      const swept = carry.store.sweep();
      const counts = applyAcks(parsed.acks);
      if (swept.expired > 0) {
        carry.onChanged?.();
      }
      this.recordQuiet({ event: 'carry-have', source: session.peerId, held: parsed.held.length, acks: parsed.acks.length, ...counts });
      return carryHaveFor(carry.store, session.peerId);
    }
    if (type === 'carry-want') {
      const parsed = parseCarryWant(message);
      if (!parsed.ok) {
        return bad(parsed.message);
      }
      const document = carry.store.get(parsed.id);
      if (document === undefined) {
        return this.refuse(session, undefined, 'unknown-document', `document ${parsed.id} is not held here (it was dropped, acknowledged, expired or never stored): nothing to do, ask again after the next carry-have`);
      }
      return buildCarryDoc(document);
    }
    const parsed = parseCarryAckFrame(message);
    if (!parsed.ok) {
      return bad(parsed.message);
    }
    const counts = applyAcks(parsed.acks);
    this.recordQuiet({ event: 'carry-ack', source: session.peerId, acks: parsed.acks.length, ...counts });
    return undefined;
  }

  /** A document that is in force here: the signed ack carriers collect (WP-8). A failure is said, never fatal (the document IS installed). */
  private ackOwn(document: unknown, status: string): void {
    const carry = this.deps.carry;
    if (!carry) {
      return;
    }
    try {
      if (recordOwnAck({ store: carry.store, self: this.deps.self, identityKeyOf: carry.identityKeyOf, document: document as SignedDocument, status })) {
        carry.onChanged?.();
      }
    } catch (e) {
      this.problem(`carry: the document is installed but its signed ack could not be kept (${(e as Error).message}): carriers keep their copy until it expires`);
    }
  }

  /** The document is in force: the relay copy of the same id must not run an installer again. A file that cannot be written is said, never fatal (the document IS installed). */
  private rememberHandled(documents: DocumentDeliveryDeps, id: string): void {
    if (!documents.handled) {
      return;
    }
    try {
      documents.handled.add(id);
      documents.handled.flush();
    } catch (e) {
      this.problem(`document ${safe(id, 40)} is installed but its id could not be remembered (${(e as Error).message}): a copy of it in the relay inbox will be applied again, which changes nothing; fix the permissions or the disk of inbox-state.json`);
    }
  }

  /** The shared applier and its answers, for a document handed over by `deliver-document` or by `carry-put` when this machine is the addressee. */
  private applyDelivered(session: PeerSession, document: unknown, documents: DocumentDeliveryDeps): ServiceAnswer {
    let result: ApplyResult;
    try {
      result = documents.apply(document);
    } catch (e) {
      this.problem(`cannot apply a delivered document (${(e as Error).message})`);
      return this.refuseDelivery(session, 'cannot-apply', `this machine could not apply the document: ${safe((e as Error).message, 400)}`);
    }
    switch (result.status) {
      case 'installed':
      case 'already-installed': {
        try {
          this.recordStrict({ event: 'document-delivered', source: session.peerId, kind: result.kind, id: result.id, outcome: result.status });
        } catch (e) {
          this.problem(`cannot write the audit log (${(e as Error).message}): delivered documents are refused until it works again`);
          return { type: 'refused', reason: 'audit-unavailable', message: `this machine cannot write its audit log (${(e as Error).message}), so it does not record who delivers: fix the disk or permissions of its audit log` };
        }
        this.rememberHandled(documents, result.id);
        this.ackOwn(document, result.status);
        // What was installed may be what a held request waits for: look at it now.
        if (result.status === 'installed') {
          this.wakeHolds();
        }
        return { type: 'deliver-ack', id: result.id, outcome: result.status, peerNow: this.deps.now() };
      }
      case 'not-enrolled':
        return this.refuseDelivery(session, 'not-enrolled', 'this machine has not pinned an admin key yet, so it cannot verify any document: finish `machine join` there first');
      case 'blocked':
        return this.refuseDelivery(session, 'invalid-admin-key', safe(result.message, 600));
      case 'unverified':
        // A document of a newer envelope version cannot be checked (its signature domain is unknown): say that, not "altered or forged".
        if (result.reason === 'unknown-version') {
          return this.refuseDelivery(session, 'unknown-version', 'this machine runs a build that does not read this document envelope version (it was sent by a newer machine, or by one that is too old): run `machine cli update` on this machine and on the sender', { kind: result.kind });
        }
        return this.refuseDelivery(session, 'unverified', `the document is not a valid document of this machine's admin (${safe(result.reason, 40)}): it was altered, signed by another key, or is not a document`, { kind: result.kind });
      case 'deferred':
        // The typed reason travels as the refusal reason: the sender stores the document in the relay inbox, where it is held and retried.
        return this.refuseDelivery(session, result.reason, safe(result.message, 600), { kind: result.kind, id: result.id });
      case 'waiting':
        return this.refuseDelivery(session, 'waiting-predecessor', safe(result.message, 600), { kind: result.kind, id: result.id });
      case 'unopenable':
        return this.refuseDelivery(session, 'cannot-open', safe(result.message, 600), { kind: result.kind, id: result.id });
      case 'refused':
        return this.refuseDelivery(session, safe(result.reason, 40), safe(result.message, 600), { kind: result.kind, id: result.id });
      case 'error':
        return this.refuseDelivery(session, 'cannot-apply', `this machine could not apply the document: ${safe(result.message, 400)}`, { kind: result.kind, id: result.id });
    }
  }

  private async handle(session: PeerSession, message: unknown, carrier: Carrier): Promise<ServiceAnswer | undefined> {
    const { deps } = this;
    const now = deps.now();
    // Request notices: without `deps.notices` they are unknown messages, exactly as for an older build.
    const kind = typeof message === 'object' && message !== null ? (message as { type?: unknown }).type : undefined;
    if (deps.notices && (kind === 'request-notice' || kind === 'request-notice-end')) {
      return this.noticeFrame(session, message, deps.notices);
    }
    if (deps.notices && kind === 'allow-set-notice') {
      return this.allowSetNoticeFrame(session, message);
    }
    if (deps.allowSets && (kind === 'allow-set-request' || kind === 'allow-set-withdraw')) {
      return this.allowSetFrame(session, message, kind, deps.allowSets);
    }
    if (deps.allowSets && kind === 'allow-set-resolve') {
      return this.allowSetResolveFrame(session, message, deps.allowSets);
    }
    if (deps.appMessages && kind === APP_MESSAGE_FRAME_TYPE) {
      return this.appMessageFrame(session, message, deps.appMessages);
    }
    if (deps.blobs && kind === 'blob-get') {
      return this.blobFrame(session, message, deps.blobs);
    }
    if (deps.documents && kind === 'deliver-document') {
      return this.deliverFrame(session, message, deps.documents);
    }
    if (deps.remoteDeny && kind === 'request-deny') {
      return this.denyFrame(session, message, deps.remoteDeny, deps.holds);
    }
    // `requests-list` (decision 74): read-only, admin-signed. Without `deps.requests` it is an unknown message, exactly as for an older build.
    if (deps.requests && typeof message === 'object' && message !== null && (message as { type?: unknown }).type === 'requests-list') {
      return this.requestsList(session, message, deps.requests);
    }
    // `policy-read` (policy-read-from-target.md): read-only, admin-signed. Without `deps.policyRead` it is an unknown message, exactly as for an older build.
    if (deps.policyRead && kind === 'policy-read') {
      return this.policyRead(session, message, deps.policyRead);
    }
    // `op-status` (policy-deltas-candidate.md 3.2): read-only, unsigned, display only. Without `deps.opStatus` it is an unknown message, exactly as for an older build.
    if (deps.opStatus && kind === 'op-status') {
      return this.opStatus(session, message, deps.opStatus);
    }
    // `requests-peek` (D-requests-peek): read-only, unsigned, for a machine of the signed notice-recipients list. Without `deps.requests.recipients` it is an unknown message.
    if (deps.requests?.recipients && kind === 'requests-peek') {
      return this.requestsPeek(session, message, deps.requests, deps.requests.recipients);
    }
    if (typeof message !== 'object' || message === null || (message as { type?: unknown }).type !== 'run') {
      // The type of the message goes in the log (Activity shows it): without it nobody can tell what the other machine sent.
      return this.refuse(session, undefined, 'unknown-message', 'this machine only understands {"type":"run"} requests', { detail: `message type ${typeof kind === 'string' ? `"${safe(kind, 40)}"` : 'missing'}` });
    }
    if (deps.startBarrier) {
      await deps.startBarrier();
    }
    const request = (message as { request?: unknown }).request;
    const claimedId = (request as { body?: { id?: unknown } } | null)?.body?.id;
    const id = typeof claimedId === 'string' ? claimedId : undefined;

    // Before any signature check: a flood costs one counter, not a verification. No `refused` audit line per dropped request: the minute has its own (runRateLimited).
    if (this.runLimiter.hit(session.peerId)) {
      return { type: 'refused', ...(id ? { id } : {}), reason: 'rate-limited', message: `too many run requests from this machine (limit ${MAX_RUNS_PER_PEER_PER_MINUTE} run requests per minute): nothing was run; wait a minute, then send the request again` };
    }

    const verified = verifyRequest(request, { sourcePublicKey: session.peerPublicKey, selfUuid: deps.self.uuid, now });
    if (!verified.ok) {
      return this.refuse(session, id, verified.reason, verified.message);
    }
    const { body } = verified;

    // The replay cache lives in memory: a request captured before a restart must not be accepted after it.
    if (body.issuedAt < this.startedAt) {
      return this.refuse(session, body.id, 'predates-start', 'request refused: it was issued before this machine\'s daemon started; send it again');
    }
    if (body.source !== session.peerId) {
      return this.refuse(session, body.id, 'source-mismatch', 'request refused: it claims to come from another machine than the one authenticated on this connection');
    }
    const fresh = this.replay.accept(body.source, body.nonce, body.expiresAt, now);
    if (!fresh.ok) {
      return this.refuse(session, body.id, fresh.reason, fresh.message);
    }

    // A wait only means something to a target that can hold (an older build ignores it and refuses at once).
    const rawWait = (message as { waitSeconds?: unknown }).waitSeconds;
    let waitSeconds: number | undefined;
    if (rawWait !== undefined) {
      if (typeof rawWait !== 'number' || !Number.isInteger(rawWait) || rawWait < 1 || rawWait > 1_000_000) {
        return this.refuse(session, body.id, 'bad-wait', 'waitSeconds must be a whole number of seconds, at least 1: the peer runs an incompatible version');
      }
      waitSeconds = rawWait;
    }

    // The payload (decision 114): the SIGNED body carries its size and SHA-256, the frame carries the bytes (base64). They must agree BEFORE anything else looks at
    // the payload, so that what is held, checked and written to the command is exactly what the caller signed for (R3).
    const rawInput = (message as { input?: unknown }).input;
    const signedInput = body.input;
    const inputLog: Record<string, Json> = signedInput !== undefined ? { input: { bytes: signedInput.bytes, sha256: signedInput.sha256 } } : {};
    // The rule the caller declared (MACH-146): written next to the size and hash on every audit line of this request that has them, so a refused request that is never held
    // still tells `machine requests` which stdin rule the Allow of the row must sign. The declaration only, never the payload.
    const declLog: Record<string, Json> = signedInput !== undefined && body.inputDecl !== undefined ? { inputDecl: body.inputDecl as unknown as Json } : {};
    let payload: Uint8Array | undefined;
    if (rawInput !== undefined || signedInput !== undefined) {
      const mismatch = (why: string): PeerAnswer => this.refuse(session, body.id, 'input-format', why, { shell: body.shell, command: body.command, ...inputLog });
      if (signedInput === undefined) {
        return mismatch('the request carries an input that its signed body does not declare: the input is refused (update the caller: `machine cli update`)');
      }
      if (rawInput === undefined) {
        return mismatch(`the signed request declares an input of ${signedInput.bytes} bytes but carries none: nothing was run`);
      }
      payload = typeof rawInput === 'string' && rawInput.length === 4 * Math.ceil(signedInput.bytes / 3) ? decodeInputFrame(rawInput) : undefined;
      if (payload === undefined) {
        return mismatch('the input of the request is not the base64 text of the bytes it declares: nothing was run');
      }
      const seen = inputDigest(payload);
      if (seen.bytes !== signedInput.bytes || seen.sha256 !== signedInput.sha256) {
        return mismatch('the input does not match the size and hash in the signed request: it was altered or swapped after signing; nothing was run');
      }
    }

    // The declaration of the caller (D-stdin-caller-declared): the payload must satisfy its OWN rule first, whatever the policy says (a request whose payload breaks the rule
    // it declares is never held and never run). The declaration is untrusted: it only narrows, the entry still decides below.
    if (payload !== undefined && body.inputDecl !== undefined) {
      const own = checkInputPayload(payload, body.inputDecl);
      if (!own.ok) {
        return this.refuse(session, body.id, own.reason, `the input does not satisfy the rule declared with it (--stdin-format, --stdin-chars, --stdin-max): ${own.message}`, { shell: body.shell, command: body.command, ...inputLog, detail: own.message });
      }
    }

    const platform = deps.platform ?? (process.platform === 'win32' ? 'windows' : 'posix');
    // The shell and the command are recorded (they passed verifyRequest: known shell, 1 to 2048 printable ASCII): `machine requests` lists them.
    // The same check runs again after a hold: an Allow is only a new policy, never a decision of this function.
    const check = (): Step => {
      const policy = deps.policy();
      const policyMode = deps.policyMode?.() ?? 'admin';
      if (!policy) {
        return { ok: false, reason: 'no-policy', message: noPolicyMessage(policyMode === 'local' ? 'local' : 'admin', deps.self.name), logged: { shell: body.shell, command: body.command, ...inputLog, ...declLog } };
      }
      const result = authorize(policy, body.source, { shell: body.shell, command: body.command }, deps.now(), (key) => deps.usage.count(key), policyMode, deps.self.name, platform);
      if (result.allowed) {
        // The entry that matched decides what the payload may be: refused here, before the call is counted or audited as accepted, and again after a hold.
        const refusedInput = inputRefusal(result.entry, payload, body.inputDecl);
        if (refusedInput !== undefined) {
          return { ok: false, reason: refusedInput.reason, message: refusedInput.message, logged: { shell: body.shell, command: body.command, ...inputLog, ...declLog, ...(refusedInput.detail !== undefined ? { detail: refusedInput.detail } : {}) } };
        }
        return { ok: true, decision: result };
      }
      // `detail` (the closest typed entry, the token and the rule that failed) goes to the LOCAL audit log only, never to the caller.
      const logged: Record<string, Json> = { shell: body.shell, command: body.command, ...inputLog, ...declLog };
      if (result.detail !== undefined) {
        logged.detail = result.detail;
      }
      // A block (deny-list.md, section 4d): the audit line names the entry as signed and the words of the admin, never the policy. Not holdable, not notified (HOLDABLE_REASONS, NOTIFIED_REASONS).
      if (result.reason === 'deny-listed') {
        logged.entry = result.deny.entry;
        if (result.deny.reason !== undefined) {
          logged.note = result.deny.reason;
        }
      }
      return {
        ok: false,
        reason: result.reason,
        message: result.message,
        logged,
        ...(result.allowedShells !== undefined ? { allowedShells: result.allowedShells } : {}),
        ...(result.renewal !== undefined ? { renewal: { ...result.renewal, note: renewalNote(result.renewal) } } : {}),
      };
    };
    let step = check();
    // A command text that no Allow can ever write (decision 123) is answered at once, whatever the wait: holding it would only tell its caller after the owner tried Allow.
    // Not held, no notice to the owner (nothing for him to decide), no payload in the audit line. The check is the one of the Allow (`unallowableCommand`).
    if (!step.ok && HOLDABLE_REASONS.includes(step.reason) && (step.allowedShells === undefined || step.allowedShells.length === 0)) {
      const never = unallowableCommand(body.shell as Shell, body.command, deps.policy()?.aliases ?? []);
      if (never !== undefined) {
        return this.refuse(session, body.id, 'cannot-be-allowed', never.message, { shell: body.shell, command: body.command, ...inputLog, ...(never.word > 0 ? { detail: `word ${never.word}, character ${never.position}` } : {}) });
      }
    }
    // Not allowed yet, with a payload and no declared rule: it cannot be held (the owner would be asked to allow an input nobody described) and the target never derives the
    // rule from the payload (D-stdin-caller-declared). The text names the flags to add.
    if (!step.ok && payload !== undefined && body.inputDecl === undefined && HOLDABLE_REASONS.includes(step.reason) && (step.allowedShells === undefined || step.allowedShells.length === 0)) {
      return this.refuse(session, body.id, 'input-declaration-missing', MISSING_DECLARATION_MESSAGE, step.logged);
    }
    // Set when the request was held and then allowed: the end of the hold is announced once the command started (or could not).
    let announce: Announce | undefined;
    // The same command is allowed under another shell: the caller used the wrong one, and no Allow of this one is expected: not held.
    if (!step.ok && waitSeconds !== undefined && deps.holds !== undefined && HOLDABLE_REASONS.includes(step.reason) && (step.allowedShells === undefined || step.allowedShells.length === 0)) {
      const outcome = await this.hold(session, carrier, { id: body.id, shell: body.shell, command: body.command, ...(body.ask !== undefined ? { ask: body.ask } : {}), ...(payload !== undefined ? { input: payload } : {}), ...(body.inputDecl !== undefined ? { inputDecl: body.inputDecl } : {}) }, waitSeconds, deps.holds, check, step);
      if (outcome.kind === 'dropped') {
        return undefined;
      }
      if (outcome.kind === 'answer') {
        return outcome.answer;
      }
      step = { ok: true, decision: outcome.decision };
      announce = outcome.announce;
    }
    if (!step.ok) {
      // A refusal an Allow could still fix, answered without a hold: the owner may want to know (the cases a hold would have kept).
      if (NOTIFIED_REASONS.includes(step.reason) && (step.allowedShells === undefined || step.allowedShells.length === 0)) {
        this.notify((n) => n.refused({ id: body.id, peer: session.peerId, peerName: this.nameOf(session), shell: body.shell, command: body.command, ...(payload !== undefined && body.inputDecl !== undefined ? { inputDecl: body.inputDecl } : {}) }));
      }
      return this.refuse(session, body.id, step.reason, step.message, step.logged, step.allowedShells);
    }
    const decision = step.decision;
    // A held request that was allowed: the page hears "allowed" when the command started, else the refusal the caller gets (once).
    let told = announce === undefined;
    const tell = (outcome: NoticeOutcome, failure?: HoldFailure): void => {
      if (!told) {
        told = true;
        announce?.(outcome, failure);
      }
    };
    const refusedAfterAllow = (answer: PeerAnswer): PeerAnswer => {
      if (answer.type === 'refused') {
        tell('refused', { reason: answer.reason, message: answer.message });
      }
      return answer;
    };
    if (this.inFlight >= (deps.maxConcurrent ?? DEFAULT_MAX_CONCURRENT)) {
      return refusedAfterAllow(this.refuse(session, body.id, 'busy', 'this machine is already running its maximum number of commands; retry shortly'));
    }

    // No audit, no execution: the acceptance is recorded BEFORE the command can run.
    try {
      // A typed entry that matched is named (its template as signed), so the log says which rule let this command through.
      // A request that used command aliases keeps both forms in the audit line (command-aliases.md section 5): what was sent, the line that runs, the names used.
      this.recordStrict({
        event: 'accepted',
        source: session.peerId,
        id: body.id,
        shell: body.shell,
        command: body.command,
        ...(decision.template !== undefined ? { template: decision.template } : {}),
        ...(decision.aliases !== undefined ? { expanded: decision.command, aliases: decision.aliases } : {}),
        ...inputLog,
      });
    } catch (e) {
      this.problem(`cannot write the audit log (${(e as Error).message}): commands are refused until it works again`);
      return refusedAfterAllow(this.refuse(session, body.id, 'audit-unavailable', `this machine cannot write its audit log (${(e as Error).message}); nothing was run. Fix the disk or permissions of the machine's audit log`));
    }
    // A call is counted when it is accepted, before it runs: a crash or a timeout never gives the call back.
    try {
      deps.usage.record(decision.entryKey);
    } catch (e) {
      this.recordQuiet({ event: 'failed', id: body.id, error: `cannot record the call: ${(e as Error).message}` });
      tell('refused', { reason: 'cannot-record-call', message: `cannot record the call (${(e as Error).message}): nothing was run` });
      throw e;
    }

    this.inFlight += 1;
    let result: RunResult;
    try {
      result = await (deps.run ?? runCommand)({
        shell: body.shell,
        // The ONE place a command reaches a launcher: the line the decision carries (the request after expansion of its signed command aliases), never the text as sent.
        command: decision.command,
        // Only an entry that declares an input gets a pipe (R2): its payload, or an empty stream when the caller sent none.
        ...(decision.entry.input !== undefined ? { stdin: payload ?? new Uint8Array(0) } : {}),
        timeoutMs: deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxOutputBytes: deps.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES,
        // WHO called, from the authenticated session (the key of the TLS channel), never from the request: a command may tell its callers apart. Overrides whatever the daemon had.
        env: { ...process.env, MACHINE_CALLER: this.nameOf(session), MACHINE_CALLER_ID: session.peerId },
        // The shell process exists: the held command was really released.
        onStarted: () => tell('allowed'),
      });
    } catch (e) {
      const why = (e as Error).message;
      this.recordQuiet({ event: 'failed', id: body.id, error: why });
      // The page ends at once with this cause (a command that never started was not "released").
      return refusedAfterAllow({ type: 'refused', id: body.id, reason: 'cannot-run', message: why });
    } finally {
      this.inFlight -= 1;
    }
    // A run that never reported its start (a fake, an older exec) is released when it ends.
    tell('allowed');
    // The command ran: a bookkeeping failure now is reported to the admin, never turned into "could not run".
    try {
      this.recordStrict({ event: 'completed', id: body.id, exitCode: result.exitCode, timedOut: result.timedOut, truncated: result.truncated, durationMs: result.durationMs });
    } catch (e) {
      this.problem(`the command ${body.id} ran but its completion audit failed (${(e as Error).message})`);
    }
    return { type: 'result', id: body.id, ...result };
  }
}

/** The peer listener plus `revalidate`: tell it that revocations were installed, so the open sessions of revoked peers are closed now. */
export interface ServicedPeerListener extends PeerListener {
  revalidate(): number;
  /** Remote commands being executed right now (a restart would kill them). */
  running(): number;
  /** The daemon starts to stop (`reason` of the shutdown): audited with what it cuts, and the holds that end with it say so. Call before `close`. */
  stopping(reason: string): void;
}

export async function startPeerListener(deps: PeerServiceDeps, where: { host: string; port: number }): Promise<ServicedPeerListener> {
  const service = new PeerService(deps);
  const listener = await listenForPeers({
    identity: deps.self.identity,
    host: where.host,
    port: where.port,
    resolvePeer: (key) => {
      const peer = deps.directory.lookup(key);
      return peer ? { peerId: peer.peerId, pairSecret: peer.pairSecret } : undefined;
    },
    onSession: (session) => {
      service.serve(session).catch((e: unknown) => deps.onProblem?.(`peer session ended with an unexpected error: ${(e as Error).message}`));
    },
    onRejected: (reason) => deps.onConnectionRejected?.(reason),
    // Hard rule 1, exception (relay-free.md 3.3): consulted ONLY for a key that is not registered; the callback itself answers "closed" unless a human opened a window.
    ...(deps.onUnknownPeer !== undefined ? { onUnknownPeer: deps.onUnknownPeer } : {}),
    ...(deps.onRegisteredKnock !== undefined ? { onRegisteredKnock: deps.onRegisteredKnock } : {}),
    ...(deps.maxFrameBytes !== undefined ? { maxFrameBytes: deps.maxFrameBytes } : {}),
  });
  return { port: listener.port, close: () => listener.close(), revalidate: () => service.revalidate(), running: () => service.running(), stopping: (reason) => service.stopping(reason) };
}

export interface RunOnPeerInput {
  identity: SigningKeyPair;
  source: string;
  target: string;
  shell: Shell;
  command: string;
  /** Epoch seconds. */
  now: number;
  /** What the caller asks the OWNER for (`--times`, `--for`, `--why`): inside the signed body, needs `waitSeconds` (only a held request has an owner to ask). */
  ask?: CallerAsk;
  /** How long to wait for the answer; defaults to the wait (if any) plus the server's command timeout plus a margin. */
  timeoutMs?: number;
  /** Ask the target to HOLD the request up to this many seconds when it is not allowed yet (`--wait`). The target may cap it. */
  waitSeconds?: number;
  /** The payload for the stdin of the command (stdin-input.md): its size and SHA-256 go in the signed body, its bytes in the frame (base64). */
  input?: Uint8Array;
  /** The rule the caller declares for that payload (D-stdin-caller-declared): in the signed body, validated by the target; needs `input`. */
  inputDecl?: InputDeclaration;
  /** While a wait is pending: called every `everyMs` with the seconds left of the wait asked for. */
  progress?: { everyMs: number; onTick: (secondsLeft: number) => void };
  /** Called once when no answer came within `afterMs`: the request is held, or the command is slow. A quick answer never calls it. */
  notice?: { afterMs: number; onNotice: () => void };
}

/** Ask a connected peer to run one command and return its answer, which may be a refusal with its cause. */
export async function runOnPeer(session: PeerSession, input: RunOnPeerInput): Promise<PeerAnswer> {
  if (input.input !== undefined && input.input.length > INPUT_MAX_BYTES_CEILING) {
    throw new Error(`the input is ${input.input.length} bytes: the protocol carries at most ${INPUT_MAX_BYTES_CEILING / 1024} KiB (${INPUT_MAX_BYTES_CEILING} bytes) on stdin; send less, nothing was sent`);
  }
  const timeoutMs = input.timeoutMs ?? holdAnswerTimeoutMs(input.waitSeconds ?? 0, DEFAULT_TIMEOUT_MS);
  const body = newRequest({ source: input.source, target: input.target, shell: input.shell, command: input.command, now: input.now, ...(input.ask !== undefined ? { ask: input.ask } : {}), ...(input.input !== undefined ? { input: inputDigest(input.input) } : {}), ...(input.inputDecl !== undefined ? { inputDecl: input.inputDecl } : {}) });
  session.send({ type: 'run', request: signRequest(body, input.identity.privateKeyPkcs8), ...(input.waitSeconds !== undefined ? { waitSeconds: input.waitSeconds } : {}), ...(input.input !== undefined ? { input: Buffer.from(input.input).toString('base64') } : {}) });
  const startedAt = Date.now();
  let ticker: NodeJS.Timeout | undefined;
  if (input.waitSeconds !== undefined && input.progress !== undefined) {
    const { everyMs, onTick } = input.progress;
    const waitSeconds = input.waitSeconds;
    ticker = setInterval(() => onTick(Math.max(0, waitSeconds - (Date.now() - startedAt) / 1000)), everyMs);
  }

  const noticeTimer = input.notice === undefined ? undefined : setTimeout(input.notice.onNotice, input.notice.afterMs);
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`no answer from the peer within ${timeoutMs} ms: it may be busy or unreachable; check \`machine status\` on the peer machine`)),
      timeoutMs,
    );
  });
  let answer: unknown;
  try {
    answer = await Promise.race([session.next(), deadline]);
  } catch (e) {
    // The connection ended: the caller cannot tell a held request from a running command (no "held" frame), so claim neither.
    if ((e as Error).message === 'connection closed') {
      // UTC, like the timestamps of `machine log` (the target may be in another time zone).
      const around = new Date().toISOString().slice(11, 19);
      // Only a request that asked for a wait can have been held.
      const state = input.waitSeconds !== undefined ? ' (it was either running or waiting for approval)' : '';
      throw new Error(`the connection ended before the answer: the command may or may not have run${state}; likely the target daemon restarted (a self-update does that) or its owner revoked this machine: check \`machine log\` on the target around ${around} UTC before running it again`);
    }
    throw e;
  } finally {
    clearTimeout(timer);
    clearTimeout(noticeTimer);
    if (ticker !== undefined) {
      clearInterval(ticker);
    }
  }
  if (typeof answer !== 'object' || answer === null) {
    throw new Error('the peer answered with something that is not a machine answer: the peer runs an incompatible version');
  }
  const a = answer as PeerAnswer;
  if ((a.type !== 'result' && a.type !== 'refused') || (a.id !== undefined && a.id !== body.id)) {
    throw new Error('the peer answered with an unexpected message: the peer runs an incompatible version');
  }
  return a;
}
