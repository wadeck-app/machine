import { buildDeliverDocument, clockSkewProblem, parseDeliverAck, peerClock, printable, type DeliverOutcome, type SignedDocument } from '@wadeck-app/machine-core';
import { registerCarry } from './carryOrigin.js';
import { carryFanOutFor } from './carryOriginWiring.js';
import { readMachine } from './identity.js';
import { loadNetwork } from './network.js';
import { makeNoticeConnect } from './noticeWiring.js';
import type { PeerToReach } from './peerConnect.js';

// The admin side of `deliver-document` (decision 86, distribution.md "Direct delivery first"): before a document goes to the relay inbox, the admin
// machine hands the SAME sealed, signed document straight to its addressee over the authenticated mutual-TLS channel. ONE attempt (3 s to connect,
// no wake-on-LAN); only an acknowledgement `installed` or `already-installed` counts as delivered. Every other outcome returns a cause for the person
// and the caller stores the document in the inbox exactly as before. Nothing here signs or reads a secret: it carries a document that is already sealed.

/** Connection limit per address (as the request notices and `machine run`), and the whole lookup-and-connect safety net. */
export const DIRECT_CONNECT_MS = 3000;
export const DIRECT_OVERALL_MS = 4000;
/** The target applies the document before it answers: a local, quick operation. */
export const DIRECT_ACK_TIMEOUT_MS = 5000;

/** The part of a peer session the delivery uses (a `PeerSession` fits). */
export interface DeliverSession {
  send(message: unknown): void;
  next(): Promise<unknown>;
  close(): void;
}

export type DirectCode = 'unknown-peer' | 'unreachable' | 'no-answer' | 'peer-too-old' | 'refused' | 'unexpected-answer';

/** `peerNow`: the clock of the target (epoch seconds) when it said so in its answer; absent for an older build. */
/** `handedOver`: given to a machine over its introduction session (relay-free.md section 10); it installs the document when its human confirmed the security code (outcome is then `installed` by convention, the sentence says the truth). */
export type DirectAttempt = { ok: true; outcome: DeliverOutcome; handedOver?: true; ms: number; peerNow?: number } | { ok: false; code: DirectCode; cause: string; ms: number; peerNow?: number; refusal?: DirectRefusal };

/** What a target that ANSWERED and refused said: its reason code and its own message (the advice it gives rides in the message). */
export interface DirectRefusal {
  reason: string;
  message: string;
}

/** Delivers one document to one machine; never throws. */
export type DirectDelivery = (to: { uuid: string; name: string }, document: SignedDocument) => Promise<DirectAttempt>;

export interface DirectDeliveryDeps {
  /** The trusted peer of that uuid right now, with what a connection needs; undefined when this machine does not trust it. */
  peerOf: (uuid: string) => PeerToReach | undefined;
  /** Opens the authenticated channel (the path of `machine run`). Rejects with a message that names the cause. */
  connect: (peer: PeerToReach) => Promise<DeliverSession>;
  /** Monotonic milliseconds. */
  clock?: () => number;
  /** Epoch seconds of this machine, to measure the skew with the clock the target reports (default: the system clock). */
  now?: () => number;
  /** Longest wait for the acknowledgement (default 5 s). */
  ackTimeoutMs?: number;
  /**
   * A connection that wakes the peer first when it cannot be reached (deliveryWake.ts): given the peer, returns it, or undefined when this peer has no wake setup (or wake is
   * off for this command): then `connect` is used as before. It rejects with the message of the wake that did not work. Absent: no wake (the daemon and the page).
   */
  wake?: (peer: PeerToReach) => (() => Promise<DeliverSession>) | undefined;
}

/** The target is a build that predates this document kind (or envelope version): the fix is on the target, not in the document. */
export const PEER_TOO_OLD_KIND_MESSAGE = (name: string, kind: string): string => `${name} runs a build that does not know the document kind ${kind} (it was sent by a newer machine): run \`machine cli update\` on ${name}`;

/** An older build answers `unverified` to a kind it does not know (it cannot tell it from a forgery): the hint is the only way to tell the two apart. */
export const UNVERIFIED_OLD_BUILD_HINT = (name: string): string => `if ${name} runs an older build, run \`machine cli update\` there`;

export const PEER_TOO_OLD_DELIVER_MESSAGE = (name: string): string => `${name} runs an older build that does not know the deliver-document message: run \`machine cli update\` on ${name}`;

/** One delivery function per command: a target that could not be reached is not tried again by the same command (a distribution sends several documents). */
/**
 * A policy refused as stale-base carries the version the target holds ("this machine is at version N, the document was edited from version M"): the sentence that
 * says what it means and the next step. Empty for any other refusal. A direct send reads the policy first, so this is a race with another admin, or a document signed on a copy (the target was not read).
 */
export function staleBaseNext(name: string, text: string): string {
  const m = /stale-base\)?:.*this machine is at version (\d+), the document was edited from version (\d+)/.exec(text);
  if (m === null) {
    return '';
  }
  return `. ${name} is at version ${m[1]}, this machine built on ${m[2]}: the policy of ${name} moved after it was last read here: run \`machine admin policy refresh ${name}\` and sign again. Nothing signed here is in force on ${name}: it is kept as pending, not as the base of the next change`;
}

export function createDirectDelivery(deps: DirectDeliveryDeps): DirectDelivery {
  const clock = deps.clock ?? (() => performance.now());
  const ackTimeoutMs = deps.ackTimeoutMs ?? DIRECT_ACK_TIMEOUT_MS;
  const now = deps.now ?? (() => Math.floor(Date.now() / 1000));
  const skipped = new Map<string, { code: DirectCode; cause: string }>();

  return async (to, document) => {
    const started = clock();
    const fail = (code: DirectCode, cause: string, remember = false): DirectAttempt => {
      if (remember) {
        skipped.set(to.uuid, { code, cause });
      }
      return { ok: false, code, cause, ms: Math.round(clock() - started) };
    };
    const known = skipped.get(to.uuid);
    if (known !== undefined) {
      return fail(known.code, known.cause);
    }
    const peer = deps.peerOf(to.uuid);
    if (peer === undefined) {
      return fail('unknown-peer', `this machine does not trust ${to.name} as a peer, so there is no channel to it`, true);
    }
    let session: DeliverSession;
    try {
      const waking = deps.wake?.(peer);
      session = await (waking === undefined ? deps.connect(peer) : waking());
    } catch (e) {
      return fail('unreachable', printable((e as Error).message, 400), true);
    }
    let timer: NodeJS.Timeout | undefined;
    try {
      session.send(buildDeliverDocument(document));
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`no answer from ${peer.name} within ${ackTimeoutMs} ms`)), ackTimeoutMs);
      });
      let answer: unknown;
      try {
        answer = await Promise.race([session.next(), deadline]);
      } catch (e) {
        const message = (e as Error).message;
        return fail('no-answer', message.startsWith('no answer') ? message : `the connection to ${peer.name} broke before it answered (${printable(message, 200)})`);
      }
      const ack = parseDeliverAck(answer);
      if (ack.ok) {
        if (ack.id !== document.body.id) {
          return fail('unexpected-answer', `${peer.name} acknowledged another document than the one sent: it runs an incompatible version, run \`machine cli update\` on both machines`);
        }
        return { ok: true, outcome: ack.outcome, ms: Math.round(clock() - started), ...(ack.peerNow !== undefined ? { peerNow: ack.peerNow } : {}) };
      }
      const a = (typeof answer === 'object' && answer !== null ? answer : {}) as { type?: unknown; reason?: unknown; message?: unknown; peerNow?: unknown };
      if (a.type === 'refused') {
        const reason = typeof a.reason === 'string' ? printable(a.reason, 40) : 'refused';
        // An older build refuses any message it does not know as `unknown-message`.
        if (reason === 'unknown-message') {
          return fail('peer-too-old', PEER_TOO_OLD_DELIVER_MESSAGE(peer.name), true);
        }
        if (reason === 'unknown-kind') {
          return fail('peer-too-old', PEER_TOO_OLD_KIND_MESSAGE(peer.name, printable(String(document.body.kind), 40)));
        }
        const text = typeof a.message === 'string' ? printable(a.message, 500) : 'no detail';
        const peerNow = peerClock(a.peerNow);
        // A refusal for the date of the document, with the clock of the target: say which clock is off and by how much, not just "check the clocks".
        const skew = reason === 'not-yet-valid' ? clockSkewProblem(peer.name, peerNow, now()) : undefined;
        const failed = fail('refused', skew !== undefined ? `${peer.name} refused the document (not-yet-valid): ${skew}` : reason === 'unverified' ? `${peer.name} refused the document (unverified): ${UNVERIFIED_OLD_BUILD_HINT(peer.name)}; otherwise it was altered or signed by another key` : `${peer.name} refused the document (${reason}): ${text}${staleBaseNext(peer.name, text)}`);
        return { ...failed, ...(peerNow !== undefined ? { peerNow } : {}), refusal: { reason, message: text } };
      }
      return fail('unexpected-answer', `${peer.name} answered something that is not an acknowledgement of the document: it runs an incompatible version, run \`machine cli update\` on both machines`);
    } finally {
      clearTimeout(timer);
      session.close();
    }
  };
}

/** The sentence a person reads for one attempt (CLI line and page message): the success colour for a delivery, the warning colour for a fallback. */
/** The success sentence; `what` is the outcome (or a count of documents), `ms` the time it took. */
export function describeDirect(name: string, what: string, ms: number): string {
  return `Delivered directly to ${name} (${what}, ${(ms / 1000).toFixed(1)} s)`;
}

export function describeAttempt(name: string, attempt: DirectAttempt): string {
  if (attempt.ok) {
    return describeDirect(name, attempt.outcome, attempt.ms);
  }
  const where = `stored in the relay inbox, it installs it when it comes back (next poll within 60 s, or 5 s while it holds a request)`;
  if (attempt.code === 'unreachable' || attempt.code === 'unknown-peer' || attempt.code === 'no-answer') {
    return `${name} is not reachable directly: ${where}. Cause: ${attempt.cause}`;
  }
  return `${name} did not take the document directly: ${where}. Cause: ${attempt.cause}`;
}

export interface DirectOptions {
  /** Tests only: let a record point to loopback. */
  allowLocal?: boolean;
  now?: () => number;
  /** The wake of the CLI command that sends (deliveryWake.ts); absent for the daemon and the page, which never wake. */
  wake?: DirectDeliveryDeps['wake'];
  /** `false`: a document nobody took is NOT handed to the carriers (default: it is, carriers.md WP-11; the hand-over is in `put` of distribute.ts). */
  carry?: false;
}

/** The real thing for a config directory: the trusted peers of this machine, the pinned addresses or the signed address record, the mutual-TLS channel. */
export function directDeliveryFor(configDir: string, options: DirectOptions = {}): DirectDelivery {
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  // Read at the first delivery: a machine without identity says so as the cause of the fallback instead of failing the command that asked.
  let connect: ReturnType<typeof makeNoticeConnect> | undefined;
  const delivery = createDirectDelivery({
    now,
    ...(options.wake !== undefined ? { wake: options.wake } : {}),
    peerOf: (uuid) => loadNetwork(configDir, now()).directory.find(uuid),
    connect: async (peer) => {
      // The lookup plus the connection is bounded as a whole; a connection that finishes after the limit is closed.
      let timer: NodeJS.Timeout | undefined;
      let late = false;
      const limit = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          late = true;
          reject(new Error(`no connection to ${peer.name} within ${DIRECT_OVERALL_MS} ms (address lookup and handshake)`));
        }, DIRECT_OVERALL_MS);
      });
      connect ??= makeNoticeConnect(configDir, readMachine(configDir), now, options.allowLocal === true);
      const connecting = connect(peer);
      connecting.then(
        (s) => {
          if (late) {
            s.close();
          }
        },
        () => undefined,
      );
      try {
        return await Promise.race([connecting, limit]);
      } finally {
        clearTimeout(timer);
      }
    },
  });
  // The carriers of the same configuration directory: `put` hands them what this delivery could not (carriers.md WP-11).
  if (options.carry !== false) {
    registerCarry(delivery, carryFanOutFor(configDir, { now, ...(options.allowLocal === true ? { allowLocal: true } : {}) }));
  }
  return delivery;
}
