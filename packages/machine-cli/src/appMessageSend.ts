import { appMessageFrame, buildAppMessage, parseAppMessageAnswer, type SignedAppMessage } from '@wadeck-app/machine-core';
import type { PeerSession } from '@wadeck-app/machine-transport';
import type { AppMessageOutboxStore } from './appMessageOutbox.js';

// The sender side of a DIRECT app-message (distributed-mode.md plan step 6): build, record in the outbox BEFORE the first send, send over a peer session,
// and remove from the outbox only on the addressee's SIGNED ack. Anything else leaves the message waiting, with the cause and the fix. Nothing here wakes a
// machine (K5): an unreachable target is said, not woken.

export const APP_MESSAGE_ANSWER_TIMEOUT_MS = 15_000;

export interface AppMessageSenderDeps {
  /** This machine: the origin and the signer. */
  self: { uuid: string; privateKeyPkcs8: Uint8Array };
  outbox: AppMessageOutboxStore;
  /** Epoch seconds. */
  now: () => number;
  /** The registered machine for a uuid (its name and the identity key the payload is sealed to and the ack is checked with); undefined when unknown. */
  peer: (uuid: string) => { name: string; identityPublicKey: string } | undefined;
  /** Opens a session to the machine (never wakes it). Rejects when it cannot be reached. */
  connect: (uuid: string) => Promise<Pick<PeerSession, 'send' | 'next' | 'close'>>;
  timeoutMs?: number;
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
  deps.outbox.enqueue(message);
  return deliverAppMessage(deps, message);
}

/** Sends again what the outbox says is due (retry delay 60 s doubling to 1 h, expired messages are removed and audited). One result per message. */
export async function flushAppMessageOutbox(deps: AppMessageSenderDeps): Promise<AppMessageSendResult[]> {
  const results: AppMessageSendResult[] = [];
  for (const entry of deps.outbox.due()) results.push(await deliverAppMessage(deps, entry.message));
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
        if (result.outcome === 'refused') return waiting('bad-ack', `${name} sent an acknowledgement that does not verify (${result.message}).`);
        // `unknown-message`: the outbox no longer holds it (acknowledged by an earlier attempt): the result is the same.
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
