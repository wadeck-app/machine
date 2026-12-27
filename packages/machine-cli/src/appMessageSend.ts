import { appMessageFrame, buildAppMessage, parseAppMessageAnswer, type OutboxEntry, type SignedAppMessage } from '@wadeck-app/machine-core';
import type { PeerSession } from '@wadeck-app/machine-transport';
import type { AppMessageOutboxStore } from './appMessageOutbox.js';

// The sender side of a DIRECT app-message (distributed-mode.md plan step 6): build, record in the outbox BEFORE the first send, send over a peer session,
// and remove from the outbox only on the addressee's SIGNED ack. Anything else leaves the message waiting, with the cause and the fix. Nothing here wakes a
// machine (K5): an unreachable target is said, not woken.

export const APP_MESSAGE_ANSWER_TIMEOUT_MS = 15_000;

/** What the sender needs of the outbox: the file store, or a handle that re-reads it on every call (`reloadingOutbox`). */
export type AppMessageOutboxPort = Pick<AppMessageOutboxStore, 'enqueue' | 'list' | 'due' | 'ack' | 'markSent' | 'sweep'>;

export interface AppMessageSenderDeps {
  /** This machine: the origin and the signer. */
  self: { uuid: string; privateKeyPkcs8: Uint8Array };
  outbox: AppMessageOutboxPort;
  /** Epoch seconds. */
  now: () => number;
  /** The registered machine for a uuid (its name and the identity key the payload is sealed to and the ack is checked with); undefined when unknown. */
  peer: (uuid: string) => { name: string; identityPublicKey: string } | undefined;
  /** Opens a session to the machine (never wakes it). Rejects when it cannot be reached. */
  connect: (uuid: string) => Promise<Pick<PeerSession, 'send' | 'next' | 'close'>>;
  timeoutMs?: number;
  /** Called with the built message BEFORE it is written to the outbox (the per-message wake preference must exist before a flusher can see the message). */
  beforeEnqueue?: (message: SignedAppMessage) => void;
}

export type SendWaitingReason = 'unreachable' | 'no-answer' | 'in-doubt' | 'not-allowed' | 'refused' | 'no-handler' | 'handler-failed' | 'peer-too-old' | 'invalid-answer' | 'bad-ack';

export type AppMessageSendResult =
  | { state: 'acked'; id: string; to: string; topic: string; status: 'handled' | 'duplicate' }
  | { state: 'waiting'; id: string; to: string; topic: string; reason: SendWaitingReason; message: string };

export interface SendAppMessageInput {
  to: string;
  topic: string;
  payload: Uint8Array;
  lifetimeSeconds?: number;
  idempotencyKey?: string;
}

const iso = (seconds: number): string => new Date(seconds * 1000).toISOString();

/**
 * Builds the message, writes it to the outbox, then tries once. Throws only for what must be fixed before anything is queued (unknown addressee, bad topic,
 * payload too large, outbox full): then NOTHING was queued. Every later outcome is a result: the message is in the outbox or acknowledged.
 */
export async function sendAppMessage(deps: AppMessageSenderDeps, input: SendAppMessageInput): Promise<AppMessageSendResult> {
  const target = deps.peer(input.to);
  if (target === undefined) {
    throw new Error(`machine ${input.to} is not registered on this machine: nothing was queued. List the machines this one trusts with \`machine list\``);
  }
  const message = buildAppMessage({
    origin: deps.self.uuid,
    originPrivateKeyPkcs8: deps.self.privateKeyPkcs8,
    to: input.to,
    recipientIdentityPublicKey: target.identityPublicKey,
    topic: input.topic,
    payload: input.payload,
    now: deps.now(),
    ...(input.lifetimeSeconds !== undefined ? { lifetimeSeconds: input.lifetimeSeconds } : {}),
    ...(input.idempotencyKey !== undefined ? { idempotencyKey: input.idempotencyKey } : {}),
  });
  deps.beforeEnqueue?.(message);
  deps.outbox.enqueue(message);
  return deliverAppMessage(deps, message);
}

/** Reasons that a later try can fix by itself: the machine is off, unreachable or did not answer in time. The message is `queued`, not failed. */
export const QUEUED_REASONS: readonly SendWaitingReason[] = ['unreachable', 'no-answer'];

export interface FlushOptions {
  /**
   * A CONTACT flush (start, wake, network change, a peer that connects): sends every message not tried in the last `minIntervalSeconds`, even when its retry delay
   * has not passed (the machine was just seen). Absent: only what the retry schedule says is due (60 s doubling to 1 h).
   */
  minIntervalSeconds?: number;
  /** Only the messages for this machine. */
  to?: string;
  /** Called once per addressee, before the first delivery to it (the optional wake of a machine that does not answer). Must not throw. */
  beforeDial?: (uuid: string) => Promise<void>;
  /** Whether a message may wake its addressee (default: yes). `beforeDial` is called for an addressee only when at least one of its messages may. */
  needsWake?: (entry: OutboxEntry) => boolean;
}

/** Sends again what the outbox says is due (retry delay 60 s doubling to 1 h, expired messages are removed and audited). One result per message. */
export async function flushAppMessageOutbox(deps: AppMessageSenderDeps, options: FlushOptions = {}): Promise<AppMessageSendResult[]> {
  const results: AppMessageSendResult[] = [];
  let entries;
  if (options.minIntervalSeconds === undefined) {
    entries = deps.outbox.due();
  } else {
    // `due()` sweeps the expired ones; a contact flush does the same before it looks.
    deps.outbox.sweep();
    const now = deps.now();
    const min = options.minIntervalSeconds;
    entries = deps.outbox.list().filter((e) => e.lastAttemptAt === null || now - e.lastAttemptAt >= min);
  }
  if (options.to !== undefined) {
    entries = entries.filter((e) => e.to === options.to);
  }
  const prepared = new Set<string>();
  const mayWake = options.needsWake ?? (() => true);
  for (const entry of entries) {
    if (options.beforeDial !== undefined && !prepared.has(entry.to) && entries.some((e) => e.to === entry.to && mayWake(e))) {
      prepared.add(entry.to);
      await options.beforeDial(entry.to);
    }
    results.push(await deliverAppMessage(deps, entry.message));
  }
  return results;
}

async function deliverAppMessage(deps: AppMessageSenderDeps, message: SignedAppMessage): Promise<AppMessageSendResult> {
  const { id, to, topic, notAfter } = message.body;
  const target = deps.peer(to);
  const name = target?.name ?? to;
  const base = { id, to, topic };
  const waiting = (reason: SendWaitingReason, text: string): AppMessageSendResult => {
    deps.outbox.markSent([id]);
    return { state: 'waiting', ...base, reason, message: `${text} The message ${id} stays in the outbox until ${name} acknowledges it or it expires (${iso(notAfter)}).` };
  };
  if (target === undefined) {
    return waiting('refused', `Machine ${to} is no longer registered on this machine: it cannot be reached or checked.`);
  }
  let session: Awaited<ReturnType<AppMessageSenderDeps['connect']>>;
  try {
    session = await deps.connect(to);
  } catch (e) {
    return waiting('unreachable', `${name} is not reachable (${(e as Error).message}); nothing was woken. Wake it (\`machine wake ${name}\`) or wait until it is awake: the message is sent again then.`);
  }
  const timeoutMs = deps.timeoutMs ?? APP_MESSAGE_ANSWER_TIMEOUT_MS;
  let timer: NodeJS.Timeout | undefined;
  try {
    session.send(appMessageFrame(message));
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer from ${name} within ${timeoutMs} ms`)), timeoutMs);
    });
    let answer: unknown;
    try {
      answer = await Promise.race([session.next(), deadline]);
    } catch (e) {
      const why = (e as Error).message;
      return waiting('no-answer', `${why.startsWith('no answer') ? why : `the connection to ${name} broke before it answered (${why})`}: ${name} may or may not have handled the message; it never runs it twice, so sending it again is safe. Check \`machine status\` on ${name}.`);
    }
    const parsed = parseAppMessageAnswer(answer, id);
    switch (parsed.kind) {
      case 'acked': {
        const result = deps.outbox.ack(parsed.ack, (uuid) => (uuid === to ? target.identityPublicKey : undefined));
        if (result.outcome === 'refused') {
          return waiting('bad-ack', `${name} sent an acknowledgement that does not verify (${result.message}).`);
        }
        // `unknown-message` is accepted only when the ack names THIS message (the outbox no longer holds it: acknowledged by an earlier attempt). An ack of
        // another message (replayed by a hostile peer) is not a delivery proof (MACH-270).
        if (result.outcome === 'unknown-message' && (parsed.ack as { body?: { messageId?: unknown } } | null)?.body?.messageId !== id) {
          return waiting('bad-ack', `${name} sent a signed acknowledgement of another message, not of ${id}: it is not a delivery proof (a replayed answer?).`);
        }
        return { state: 'acked', ...base, status: parsed.status };
      }
      case 'not-acked':
        return waiting(parsed.status, `${name} did not acknowledge it (${parsed.status}): ${parsed.message}`);
      case 'refused': {
        const reason: SendWaitingReason = parsed.reason === 'no-handler' || parsed.reason === 'handler-failed' ? parsed.reason : 'refused';
        return waiting(reason, `${name} refused the message (${parsed.reason}): ${parsed.message}`);
      }
      case 'peer-too-old':
        return waiting('peer-too-old', parsed.message);
      case 'invalid':
        return waiting('invalid-answer', parsed.message);
    }
  } finally {
    clearTimeout(timer);
    session.close();
  }
}
