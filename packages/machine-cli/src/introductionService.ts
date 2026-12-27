import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  CANDIDACY_FRAME_MAX_BYTES,
  formatFullKeyFingerprint,
  keyId,
  INTRODUCTION_FAILURES_TOTAL,
  INTRODUCTION_FIRST_PROOF_WAIT_MS,
  IntroductionWindow,
  introductionMinutes,
  newIntroductionPin,
  parseCandidacyFrame,
  tryKeyId,
  type AddressEntry,
  type CandidacyFrame,
  type Json,
  type WindowCloseReason,
} from '@wadeck-app/machine-core';
import type { GuestAdmission, PeerSession } from '@wadeck-app/machine-transport';
import { adminKeyFile, adminPinFile } from './admin.js';
import { describeAddress } from './peerAddresses.js';

// The introduction window of the daemon (relay-free.md section 3, decisions 145 to 149, hard rule 1 as amended): a human opens it over the local API, ONE unregistered key
// that proves the introduction PIN speaks the `candidacy` frames, the approver's decision is forwarded to the waiting session. Memory only: a restart closes it. The window
// grants no right: the approval it forwards is admin-signed and sealed to the candidate (hard rules 4 and 11). The PIN (4 digits) is returned by `open` once and held nowhere else.

/** What the approval may weigh, as for the relay (relay-api.md "Decision"). */
export const APPROVAL_MAX_BYTES = 16 * 1024;
/** A guest receives at most the candidacy (4 KiB) and is answered with at most an approval and its envelope. */
// (a sealed document is at most 64 KiB, and rides in a small envelope).
const GUEST_SEND_MAX_BYTES = 128 * 1024;
/** A guest whose proof verified must send its candidacy within this time. */
const DEFAULT_CANDIDACY_TIMEOUT_MS = 10_000;
/** After a final answer the session is left this long to be read, then closed. */
const LINGER_MS = 5_000;
/** The approved machine keeps its session this long after the decision: it receives the documents the approver delivers next (`deliver`), until `finish`. */
const APPROVED_LINGER_MS = 60_000;
/** Longest wait for the acknowledgement of one document (the machine only keeps it until its human confirmed the security code). */
const DEFAULT_DELIVER_TIMEOUT_MS = 5_000;

export type IntroductionRefusal = 'no-daemon' | 'no-admin-key' | 'not-enrolled' | 'already-open' | 'bad-minutes';
export type IntroductionOpenAnswer =
  | { ok: true; pin: string; minutes: number; /** Epoch seconds. */ expiresAt: number; addresses: string[]; addressProblem?: string; /** What the discovery says about this window (a public network that is not scanned: use `join --via`). Absent: nothing to say. */ discoveryNote?: string }
  | { ok: false; reason: IntroductionRefusal; message: string };

/** One thing that happened at the window, for the live lines of `machine admin invite` (memory only, bounded; never a PIN). */
export interface IntroductionEvent {
  seq: number;
  /** Epoch milliseconds. */
  atMs: number;
  /** scan: the discovery answered a scan from this address; connected: a TLS connection of an unknown key reached the window; wrong-pin: a proof failed because the PIN differs; failed: another failed proof (see cause); accepted: the PIN was proven and a candidacy came. */
  kind: 'scan' | 'connected' | 'wrong-pin' | 'failed' | 'accepted' | 'refused';
  address: string;
  /** wrong-pin: the number of failed proofs so far (the window closes at 3). */
  attempt?: number;
  cause?: IntroductionFailureCause;
  /** accepted: the name the candidate gave. */
  name?: string;
  /** refused: why the window turned this connection away (before any proof was judged). */
  refusal?: IntroductionRefusalCause;
}

/** Why a connection was turned away before its proof was judged (audit `introduction-refused`, live line, daemon log). */
export type IntroductionRefusalCause = 'closed' | 'slot-taken' | 'too-many-guests' | 'too-many-guests-per-address' | 'window-closed' | 'already-registered';

/** Why a proof failed, as a class (audit and live lines): the PIN never appears. */
export type IntroductionFailureCause = 'wrong-pin' | 'old-introduction-version' | 'timeout' | 'malformed' | 'connection-closed';

/** The cause class of a failed proof as the transport reports it. */
export function failureCause(code: 'bad-proof' | 'late' | 'oversize' | 'closed-early', detail: string): IntroductionFailureCause {
  if (code === 'late') {
    return 'timeout';
  }
  if (code === 'oversize') {
    return 'malformed';
  }
  if (code === 'closed-early') {
    return 'connection-closed';
  }
  return /older version/.test(detail) ? 'old-introduction-version' : 'wrong-pin';
}

/** Lines of one kind written to the audit log per window: a stranger on the LAN must not be able to fill the log (the live feed is bounded too). */
const AUDIT_EVENTS_PER_KIND = 20;
const EVENTS_KEPT = 100;

export interface CandidateInfo {
  id: string;
  name: string;
  hostname: string;
  address: string;
  connected: boolean;
  /** Full fingerprint of the key of the TLS session this candidate proved (the one `machine join` prints on its side): what the approver compares before answering y. */
  fingerprint: string;
  status: 'pending' | 'approved' | 'rejected';
}

export type IntroductionStatusAnswer = {
  ok: true;
  open: boolean;
  /** Epoch seconds. */ expiresAt?: number;
  closedBecause?: WindowCloseReason;
  failures?: number;
  /** Connections that are in TLS and wait for a PIN to be typed (review L3): they hold a slot of the small guest pool. */
  idleGuests?: number;
  candidate?: CandidateInfo;
  /** The events newer than the cursor the caller gave (all kept ones without a cursor). */
  events?: IntroductionEvent[];
  /** The sequence number of the newest event: the cursor for the next call. */
  lastEvent?: number;
};

/** A candidacy in the shape of the relay entry, so that the approver reviews both the same way. */
export interface IntroductionCandidacy {
  id: string;
  name: string;
  hostname: string;
  observedIp: string;
  identityPublicKey: string;
  /** Full fingerprint of that key (the key is the one of the TLS session: parseCandidacyFrame refuses any other). */
  fingerprint: string;
  random: string;
  uuid: string;
  policyMode?: string;
  /** Epoch seconds. */
  createdAt: number;
  expiresAt: number;
  status: 'pending';
  source: 'introduction';
}

export type IntroductionDecision = { id: string; approval: unknown } | { id: string; reject: true } | { id: string };
export type IntroductionDecideAnswer =
  | { ok: true }
  | { ok: false; reason: 'no-window' | 'unknown' | 'not-connected' | 'too-large' | 'already-decided' | 'bad-request'; message: string };

export type IntroductionDeliverAnswer =
  | { ok: true }
  | { ok: false; reason: 'unknown' | 'not-approved' | 'not-connected' | 'no-answer' | 'bad-request'; message: string };

export interface IntroductionDeps {
  configDir: string;
  /** Epoch milliseconds. */
  nowMs: () => number;
  /** One audit line (the one writer that holds the chain head). Never receives a key, a MAC or a passphrase. */
  audit: (entry: Record<string, Json>) => void;
  log: (line: string) => void;
  /** Where peers reach this machine (the discovery of the daemon). */
  addresses: () => { addresses: AddressEntry[]; problem?: string };
  /** What the discovery says about the window just opened (public networks are not scanned). Absent: nothing. */
  discoveryNote?: () => Promise<string | undefined>;
  /** Tests only. */
  candidacyTimeoutMs?: number;
  deliverTimeoutMs?: number;
  random?: (n: number) => Buffer;
  /** Tests only: the source of the PIN draw (2 bytes at a time). */
  pinRandom?: (n: number) => Buffer;
}

export interface IntroductionService {
  open(request: { minutes?: number }): Promise<IntroductionOpenAnswer>;
  close(): IntroductionStatusAnswer;
  /** `since`: the cursor (`lastEvent` of the previous answer): only newer events come back. */
  status(since?: number): IntroductionStatusAnswer;
  /** The discovery answered a scan from this address (only while a window is open). */
  noteScan(address: string): void;
  candidacies(): IntroductionCandidacy[];
  decide(decision: IntroductionDecision): IntroductionDecideAnswer;
  /** After an approval: hands one sealed, admin-signed document to the approved machine over its session; resolves when the machine acknowledged it (it installs it once its human confirmed the security code). */
  deliver(id: string, document: unknown): Promise<IntroductionDeliverAnswer>;
  /** Nothing more comes for the approved machine: it is told, and its session ends shortly after. */
  finish(id: string): { ok: true } | { ok: false; reason: 'unknown' | 'not-approved' | 'not-connected'; message: string };
  /** A machine REGISTERED here knocked with an introduction proof (it joins again): audited, shown live and logged while a window is open. */
  onRegisteredKnock(info: { peerId: string; peerPublicKey: string; remoteAddress: string }): void;
  /** The one callback of `listenForPeers` (hard rule 1, amended). */
  onUnknownPeer(info: { peerPublicKey: string; remoteAddress: string }): GuestAdmission | { refused: string } | undefined;
  /** The daemon stops: the window closes (audited) and the guest sessions end. */
  stop(): void;
}

interface Candidate {
  id: string;
  frame: CandidacyFrame;
  address: string;
  createdAt: number;
  status: 'pending' | 'approved' | 'rejected';
  session: PeerSession | undefined;
  /** Documents sent and waiting for their acknowledgement, by document id. */
  waiting: Map<string, () => void>;
}

export const REFUSAL_TEXT: Record<IntroductionRefusalCause, string> = {
  closed: 'the window is closed',
  'slot-taken': 'another machine holds the only slot of this window',
  'too-many-guests': 'too many connections are waiting for a PIN (the guest pool is full)',
  'too-many-guests-per-address': 'this address already has its share of connections waiting for a PIN',
  'window-closed': 'the window closed before the proof was answered',
  'already-registered': 'this machine is already registered here (enrolled before): run `machine admin revoke <name>` first, then let it join again',
};

export function createIntroductionService(deps: IntroductionDeps): IntroductionService {
  let window: IntroductionWindow | undefined;
  let candidate: Candidate | undefined;
  let closeAudited = true;
  let timer: NodeJS.Timeout | undefined;
  const sessions = new Set<PeerSession>();
  // Guest connections in TLS that wait for a PIN (review L2, L3): destroyed when the window ends, counted for the status line.
  const waiting = new Set<{ drop: () => void }>();
  const dropWaiting = (): void => {
    for (const w of [...waiting]) w.drop();
  };
  const seconds = (ms: number) => Math.floor(ms / 1000);
  let events: IntroductionEvent[] = [];
  let seq = 0;
  const audited = { connected: 0, scanned: 0, refused: 0 };
  const push = (event: Omit<IntroductionEvent, 'seq' | 'atMs'>): void => {
    events.push({ ...event, seq: ++seq, atMs: deps.nowMs() });
    if (events.length > EVENTS_KEPT) {
      events = events.slice(-EVENTS_KEPT);
    }
  };

  const write = (entry: Record<string, Json>): void => {
    try {
      deps.audit(entry);
    } catch (e) {
      deps.log(`introduction: the audit line ${String(entry['event'])} could not be written: ${(e as Error).message}`);
    }
  };

  /** Audits the end of the window once, whatever ended it (the clock included), and lets the guest sessions go after their last answer. */
  function noticeClosed(): void {
    if (window === undefined || closeAudited) {
      return;
    }
    const reason = window.closedBecause();
    if (reason === undefined) {
      return;
    }
    closeAudited = true;
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    // Review L2: no connection of a closed window keeps waiting for a PIN.
    dropWaiting();
    write({ event: 'introduction-closed', reason });
    for (const s of sessions) setTimeout(() => s.close(), reason !== 'decided' ? 0 : candidate?.status === 'approved' && candidate.session === s ? APPROVED_LINGER_MS : LINGER_MS).unref();
  }

  /** One turned-away connection of an open window: a live line, a daemon log line, and an audit line (the first AUDIT_EVENTS_PER_KIND of the window: a stranger cannot fill the log). */
  function noteRefused(address: string, refusal: IntroductionRefusalCause, extra: Record<string, Json> = {}): void {
    push({ kind: 'refused', address, refusal });
    deps.log(`introduction: connection from ${address} refused: ${REFUSAL_TEXT[refusal]}`);
    if (audited.refused++ < AUDIT_EVENTS_PER_KIND) {
      write({ event: 'introduction-refused', address, reason: refusal, ...extra });
    }
  }

  function schedule(minutes: number): void {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    // The lazy checks below cover every call; the timer makes the audit line and the end of the sessions happen on time even when nobody asks.
    timer = setTimeout(() => noticeClosed(), minutes * 60_000 + 50);
    timer.unref();
  }

  const infoOf = (c: Candidate): CandidateInfo => ({ id: c.id, name: c.frame.name, hostname: c.frame.hostname, address: c.address, connected: c.session !== undefined, fingerprint: formatFullKeyFingerprint(keyId(c.frame.identityPublicKey)), status: c.status });

  const status = (since = 0): IntroductionStatusAnswer => {
    if (window === undefined) {
      return { ok: true, open: false };
    }
    const s = window.status();
    noticeClosed();
    return { ok: true, open: s.open, expiresAt: seconds(s.expiresAtMs), ...(s.closedBecause !== undefined ? { closedBecause: s.closedBecause } : {}), failures: s.failures, idleGuests: waiting.size, ...(candidate !== undefined ? { candidate: infoOf(candidate) } : {}), events: events.filter((e) => e.seq > since), lastEvent: seq };
  };

  function handleGuest(session: PeerSession, address: string, w: IntroductionWindow): void {
    sessions.add(session);
    void (async () => {
      const limit = deps.candidacyTimeoutMs ?? DEFAULT_CANDIDACY_TIMEOUT_MS;
      let candidacyDone = false;
      const dropTimer = setTimeout(() => {
        if (!candidacyDone) {
          session.close();
        }
      }, limit);
      dropTimer.unref();
      try {
        for (;;) {
          const message = await session.next();
          if (!candidacyDone) {
            if (typeof message !== 'object' || message === null || (message as { type?: unknown }).type !== 'candidacy') {
              session.send({ type: 'refused', reason: 'unknown-message', message: 'this machine only understands a {"type":"candidacy"} message from a machine that is not yet part of the network' });
              continue;
            }
            const parsed = parseCandidacyFrame(message, session.peerPublicKey);
            if (!parsed.ok) {
              write({ event: 'introduction-failed', address, reason: 'candidacy-refused', cause: 'malformed' });
              push({ kind: 'failed', address, cause: 'malformed' });
              session.send({ type: 'candidacy-result', status: 'refused', message: parsed.message });
              setTimeout(() => session.close(), LINGER_MS).unref();
              return;
            }
            candidacyDone = true;
            clearTimeout(dropTimer);
            attach(session, address, parsed.frame);
            continue;
          }
          const ack = message as { type?: unknown; id?: unknown };
          if (ack.type === 'introduction-document-ack' && typeof ack.id === 'string') {
            candidate?.waiting.get(ack.id)?.();
            continue;
          }
          session.send({ type: 'refused', reason: 'unknown-message', message: 'this machine only understands a candidacy from a machine that is not yet part of the network' });
        }
      } catch {
        // The guest closed or broke the framing: nothing to answer.
      } finally {
        clearTimeout(dropTimer);
        sessions.delete(session);
        if (candidate?.session === session) {
          candidate.session = undefined;
        }
        // Gone before any decision (Ctrl-C, the network dropped): the slot is free at once. After an approval or a rejection the window is closed anyway.
        if (candidate === undefined || candidate.status === 'pending') {
          w.releaseSlot(session.peerPublicKey);
        }
      }
    })();
  }

  // The same key reconnecting resumes its candidacy (same id) as long as it is the same one; another frame of the same key replaces it.
  function attach(session: PeerSession, address: string, frame: CandidacyFrame): void {
    const same = candidate !== undefined && candidate.frame.identityPublicKey === frame.identityPublicKey && candidate.frame.random === frame.random && candidate.frame.uuid === frame.uuid;
    if (!same) {
      candidate = { id: (deps.random ?? randomBytes)(16).toString('hex'), frame, address, createdAt: seconds(deps.nowMs()), status: 'pending', session, waiting: new Map() };
      write({ event: 'introduction-accepted', keyId: tryKeyId(frame.identityPublicKey) ?? 'unknown', name: frame.name, hostname: frame.hostname, address });
    } else {
      (candidate as Candidate).session = session;
      (candidate as Candidate).address = address;
    }
    push({ kind: 'accepted', address, name: frame.name });
    const current = candidate as Candidate;
    if (current.status === 'rejected') {
      session.send({ type: 'candidacy-result', status: 'rejected' });
    } else {
      session.send({ type: 'candidacy-result', status: 'pending' });
    }
  }

  return {
    async open(request) {
      const minutes = introductionMinutes(request.minutes);
      if (!minutes.ok) {
        return { ok: false, reason: 'bad-minutes', message: minutes.message };
      }
      if (window !== undefined && window.isOpen()) {
        return { ok: false, reason: 'already-open', message: 'an introduction window is already open on this machine: its PIN was shown once and is not kept anywhere. Close it with `machine admin invite --close`, then open a new one' };
      }
      noticeClosed();
      if (!existsSync(adminPinFile(deps.configDir))) {
        return { ok: false, reason: 'not-enrolled', message: 'this machine is not part of a network yet (no admin key is pinned): enroll it first (`machine join`, or `machine setup` for the first machine), then run `machine admin invite`' };
      }
      if (!existsSync(adminKeyFile(deps.configDir))) {
        return {
          ok: false,
          reason: 'no-admin-key',
          message: `this machine holds no encrypted admin key (${adminKeyFile(deps.configDir)} does not exist), so it could not sign the approval of the new machine: run \`machine admin invite\` on a machine that holds the admin key, or have one send it here first (\`machine admin share-key --to <this machine>\` there, then \`machine admin key accept\` here). Nothing was opened`,
        };
      }
      const pin = newIntroductionPin(deps.pinRandom);
      window = new IntroductionWindow({ pin, minutes: minutes.minutes, nowMs: deps.nowMs });
      candidate = undefined;
      events = [];
      audited.connected = 0;
      audited.scanned = 0;
      closeAudited = false;
      schedule(minutes.minutes);
      write({ event: 'introduction-opened', minutes: minutes.minutes });
      const found = deps.addresses();
      const note = await deps.discoveryNote?.();
      return {
        ok: true,
        pin,
        minutes: minutes.minutes,
        expiresAt: seconds(window.status().expiresAtMs),
        addresses: found.addresses.map(describeAddress),
        ...(found.problem !== undefined ? { addressProblem: found.problem } : {}),
        ...(note !== undefined ? { discoveryNote: note } : {}),
      };
    },

    close() {
      window?.close('closed');
      noticeClosed();
      return status();
    },

    status,

    noteScan(address) {
      if (window === undefined || !window.isOpen()) {
        return;
      }
      push({ kind: 'scan', address });
      if (audited.scanned++ < AUDIT_EVENTS_PER_KIND) {
        write({ event: 'introduction-scanned', address });
      }
    },

    candidacies() {
      if (window === undefined || candidate === undefined || !window.isOpen()) {
        noticeClosed();
        return [];
      }
      if (candidate.status !== 'pending') {
        return [];
      }
      const c = candidate;
      return [
        {
          id: c.id,
          name: c.frame.name,
          hostname: c.frame.hostname,
          observedIp: c.address,
          identityPublicKey: c.frame.identityPublicKey,
          fingerprint: formatFullKeyFingerprint(keyId(c.frame.identityPublicKey)),
          random: c.frame.random,
          uuid: c.frame.uuid,
          ...(c.frame.policyMode !== undefined ? { policyMode: c.frame.policyMode } : {}),
          createdAt: c.createdAt,
          expiresAt: seconds(window.status().expiresAtMs),
          status: 'pending' as const,
          source: 'introduction' as const,
        },
      ];
    },

    decide(decision) {
      if (window === undefined || !window.isOpen()) {
        noticeClosed();
        return { ok: false, reason: 'no-window', message: 'no introduction window is open on this machine (it was closed, ran out, or the daemon restarted): ask the new machine to knock again after `machine admin invite`' };
      }
      if (candidate === undefined || candidate.id !== decision.id) {
        return { ok: false, reason: 'unknown', message: `no candidate of this window has the id "${String(decision.id).slice(0, 40)}": run \`machine admin approve\` to list what is waiting` };
      }
      if (candidate.status !== 'pending') {
        return { ok: false, reason: 'already-decided', message: 'this candidate was already answered' };
      }
      const approve = 'approval' in decision && decision.approval !== undefined;
      const reject = 'reject' in decision && decision.reject === true;
      if (approve === reject) {
        return { ok: false, reason: 'bad-request', message: 'a decision is either an approval or a rejection, nothing else' };
      }
      if (approve && Buffer.byteLength(JSON.stringify((decision as { approval: unknown }).approval), 'utf8') > APPROVAL_MAX_BYTES) {
        return { ok: false, reason: 'too-large', message: `the approval is larger than ${APPROVAL_MAX_BYTES} bytes: nothing was sent` };
      }
      const session = candidate.session;
      if (session === undefined) {
        return {
          ok: false,
          reason: 'not-connected',
          message: `"${candidate.frame.name}" is no longer connected (its connection ended): nothing was sent, the window stays open. Ask it to run \`machine join --via <address>\` again with the same PIN, then approve again`,
        };
      }
      try {
        session.send(approve ? { type: 'candidacy-result', status: 'approved', approval: (decision as { approval: unknown }).approval } : { type: 'candidacy-result', status: 'rejected' });
      } catch (e) {
        return { ok: false, reason: 'not-connected', message: `the answer could not be sent to "${candidate.frame.name}" (${(e as Error).message}): nothing was decided, the window stays open. Ask it to run \`machine join --via <address>\` again, then approve again` };
      }
      candidate.status = approve ? 'approved' : 'rejected';
      window.close('decided');
      noticeClosed();
      return { ok: true };
    },

    async deliver(id, document) {
      const target = candidate;
      if (target === undefined || target.id !== id) {
        return { ok: false, reason: 'unknown', message: `no candidate of this window has the id "${String(id).slice(0, 40)}": nothing was sent` };
      }
      if (target.status !== 'approved') {
        return { ok: false, reason: 'not-approved', message: `"${target.frame.name}" is not approved yet: documents can only follow an approval` };
      }
      const session = target.session;
      if (session === undefined) {
        return { ok: false, reason: 'not-connected', message: `"${target.frame.name}" is no longer connected (its connection ended): the documents were not delivered, send them again later with \`machine admin resend\`` };
      }
      const documentId = (document as { body?: { id?: unknown } } | null)?.body?.id;
      if (typeof documentId !== 'string') {
        return { ok: false, reason: 'bad-request', message: 'a document has a body.id: this one has none, nothing was sent' };
      }
      const limit = deps.deliverTimeoutMs ?? DEFAULT_DELIVER_TIMEOUT_MS;
      let timer: NodeJS.Timeout | undefined;
      const acknowledged = new Promise<boolean>((resolve) => {
        target.waiting.set(documentId, () => resolve(true));
        timer = setTimeout(() => resolve(false), limit);
      });
      try {
        session.send({ type: 'introduction-document', document });
      } catch (e) {
        clearTimeout(timer);
        target.waiting.delete(documentId);
        return { ok: false, reason: 'not-connected', message: `the document could not be sent to "${target.frame.name}" (${(e as Error).message}): send it again later with \`machine admin resend\`` };
      }
      const done = await acknowledged;
      clearTimeout(timer);
      target.waiting.delete(documentId);
      if (!done) {
        return { ok: false, reason: 'no-answer', message: `"${target.frame.name}" did not acknowledge the document within ${Math.round(limit / 1000)} s (an older build, or the connection broke)` };
      }
      return { ok: true };
    },

    finish(id) {
      const target = candidate;
      if (target === undefined || target.id !== id) {
        return { ok: false, reason: 'unknown', message: `no candidate of this window has the id "${String(id).slice(0, 40)}"` };
      }
      if (target.status !== 'approved') {
        return { ok: false, reason: 'not-approved', message: `"${target.frame.name}" is not approved` };
      }
      const session = target.session;
      if (session === undefined) {
        return { ok: false, reason: 'not-connected', message: `"${target.frame.name}" is no longer connected` };
      }
      try {
        session.send({ type: 'introduction-end' });
      } catch (e) {
        return { ok: false, reason: 'not-connected', message: `"${target.frame.name}" could not be told that nothing more comes (${(e as Error).message})` };
      }
      setTimeout(() => session.close(), LINGER_MS).unref();
      return { ok: true };
    },

    onRegisteredKnock(info) {
      // Only an open window has a human waiting for this answer; with no window the listener's own refusal line (`connection refused: ...`) is all there is.
      if (window === undefined || !window.isOpen()) {
        return;
      }
      noteRefused(info.remoteAddress, 'already-registered', { peerId: info.peerId });
    },

    onUnknownPeer(info) {
      const w = window;
      if (w === undefined || !w.isOpen()) {
        noticeClosed();
        // Byte for byte the closed listener: the transport refuses an unregistered key with its usual reason.
        return undefined;
      }
      const admitted = w.admit(info.remoteAddress, info.peerPublicKey);
      if (!admitted.ok) {
        noteRefused(info.remoteAddress, admitted.reason);
        return { refused: `introduction window: ${REFUSAL_TEXT[admitted.reason]} (${info.remoteAddress})` };
      }
      push({ kind: 'connected', address: info.remoteAddress });
      if (audited.connected++ < AUDIT_EVENTS_PER_KIND) {
        write({ event: 'introduction-connected', address: info.remoteAddress });
      }
      return {
        pairSecret: w.pairSecret(),
        maxFrameBytes: CANDIDACY_FRAME_MAX_BYTES,
        maxSendBytes: GUEST_SEND_MAX_BYTES,
        // The joiner compares a fingerprint before it types the PIN: a connection may idle that long, never past the end of the window.
        proofTimeoutMs: Math.max(1, Math.min(INTRODUCTION_FIRST_PROOF_WAIT_MS, w.status().expiresAtMs - deps.nowMs())),
        // Review L2: checked right before the server proof is written; a window that closed while the human typed gets nothing.
        stillOpen: () => {
          const open = w.isOpen();
          if (!open) {
            noticeClosed();
          }
          return open;
        },
        onWaiting: (handle) => {
          waiting.add(handle);
          return () => void waiting.delete(handle);
        },
        onRefused: (code) => noteRefused(info.remoteAddress, code),
        onProofFailed: (code, detail) => {
          const counted = w.proofFailed();
          const cause = failureCause(code, detail);
          write({ event: 'introduction-failed', address: info.remoteAddress, reason: code, cause, attempt: counted.total });
          push(cause === 'wrong-pin' ? { kind: 'wrong-pin', address: info.remoteAddress, attempt: counted.total, cause } : { kind: 'failed', address: info.remoteAddress, attempt: counted.total, cause });
          deps.log(`introduction: no valid proof from ${info.remoteAddress} (${code}: ${detail}), ${counted.total} of ${INTRODUCTION_FAILURES_TOTAL} allowed`);
          if (counted.closed) {
            deps.log(`introduction: ${INTRODUCTION_FAILURES_TOTAL} wrong proofs: the window is closed and its PIN is void (a PIN has only 4 digits). If it was not you who typed them, something on the network is guessing. Open a new window with \`machine admin invite\` when you want to enroll a machine`);
            noticeClosed();
          }
        },
        onSession: (session) => {
          const verified = w.proofVerified(info.remoteAddress, info.peerPublicKey);
          if (!verified.ok) {
            session.close();
            return;
          }
          handleGuest(session, info.remoteAddress, w);
        },
      };
    },

    stop() {
      window?.close('stopped');
      noticeClosed();
      dropWaiting();
      for (const s of sessions) s.close();
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    },
  };
}
