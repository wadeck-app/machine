import { canonicalize, type Json } from './canonical.js';
import { verifyAppMessageAck, type SignedAppMessage, type SignedAppMessageAck } from './appMessage.js';

// Outbox of app-messages (distributed-mode.md 6.1, plan step 2). A message waits here until the addressee's SIGNED ack (an object the origin verifies alone)
// or its expiry. Pure: state in, state out; the scheduler gets `now` and returns what to (re)send, it never sends and never reads a clock.

export const OUTBOX_RETRY_BASE_SECONDS = 60;
export const OUTBOX_RETRY_MAX_SECONDS = 3600;
export const OUTBOX_MAX_ENTRIES = 1024;

export interface OutboxEntry {
  id: string;
  to: string;
  topic: string;
  notAfter: number;
  /** Bytes of the signed message (audit and display; the payload itself is never shown). */
  size: number;
  enqueuedAt: number;
  attempts: number;
  lastAttemptAt: number | null;
  /** The signed message as built: payload sealed, handed to a carrier or sent on contact as is. */
  message: SignedAppMessage;
}

export interface OutboxState {
  v: 1;
  entries: Record<string, OutboxEntry>;
}

export const emptyOutbox = (): OutboxState => ({ v: 1, entries: {} });

/** Seconds to wait after the `attempts`-th attempt: 60, 120, 240 ... capped at one hour. */
export function retryDelaySeconds(attempts: number): number {
  return Math.min(OUTBOX_RETRY_BASE_SECONDS * 2 ** Math.max(0, Math.min(attempts - 1, 20)), OUTBOX_RETRY_MAX_SECONDS);
}

export function enqueueOutbox(state: OutboxState, message: SignedAppMessage, now: number): { state: OutboxState; created: boolean } {
  const id = message.body.id;
  const known = state.entries[id];
  if (known !== undefined) {
    if (canonicalize(known.message as unknown as Json) !== canonicalize(message as unknown as Json)) {
      throw new Error(
        `outbox already holds a different message with the same id ${id}: the same idempotency key was used for another content or date. Nothing was queued; use a new key for a new message, or wait for the first one to be acknowledged or to expire`,
      );
    }
    return { state, created: false };
  }
  if (Object.keys(state.entries).length >= OUTBOX_MAX_ENTRIES) {
    throw new Error(`outbox is full (${OUTBOX_MAX_ENTRIES} messages waiting for an ack): the addressees are unreachable or not acknowledging. Nothing was queued; check the peers (\`machine status\`), messages leave the outbox when acknowledged or expired`);
  }
  const entry: OutboxEntry = { id, to: message.body.to, topic: message.body.topic, notAfter: message.body.notAfter, size: canonicalize(message as unknown as Json).length, enqueuedAt: now, attempts: 0, lastAttemptAt: null, message };
  return { state: { v: 1, entries: { ...state.entries, [id]: entry } }, created: true };
}

export interface ScheduleResult {
  /** To send (or hand to a carrier) now, oldest first. */
  send: OutboxEntry[];
  /** Past their `notAfter`: the caller removes them with `removeFromOutbox` and writes the audit line. */
  expired: OutboxEntry[];
}

export function scheduleOutbox(state: OutboxState, now: number): ScheduleResult {
  const send: OutboxEntry[] = [];
  const expired: OutboxEntry[] = [];
  for (const e of Object.values(state.entries).sort((a, b) => a.enqueuedAt - b.enqueuedAt || (a.id < b.id ? -1 : 1))) {
    if (now > e.notAfter) {
      expired.push(e);
    } else if (e.lastAttemptAt === null || now >= e.lastAttemptAt + retryDelaySeconds(e.attempts)) {
      send.push(e);
    }
  }
  return { send, expired };
}

export function markAttempts(state: OutboxState, ids: readonly string[], now: number): OutboxState {
  const entries = { ...state.entries };
  for (const id of ids) {
    const e = entries[id];
    if (e !== undefined) {
      entries[id] = { ...e, attempts: e.attempts + 1, lastAttemptAt: now };
    }
  }
  return { v: 1, entries };
}

export function removeFromOutbox(state: OutboxState, ids: readonly string[]): OutboxState {
  const entries = { ...state.entries };
  for (const id of ids) delete entries[id];
  return { v: 1, entries };
}

export type AckOutcome = { outcome: 'acked'; state: OutboxState; entry: OutboxEntry } | { outcome: 'unknown-message'; state: OutboxState } | { outcome: 'refused'; state: OutboxState; message: string };

/**
 * An ack removes the message only when the addressee of THAT message signed it: the key is looked up for `entry.to`, not for whoever the ack says it is from
 * (a registered third machine cannot acknowledge for another one).
 */
export function applyAck(state: OutboxState, ack: SignedAppMessageAck, resolveKey: (uuid: string) => string | undefined): AckOutcome {
  const id = (ack as { body?: { messageId?: unknown } } | null)?.body?.messageId;
  const entry = typeof id === 'string' ? state.entries[id] : undefined;
  if (entry === undefined) {
    return { outcome: 'unknown-message', state };
  }
  const key = resolveKey(entry.to);
  if (key === undefined) {
    return { outcome: 'refused', state, message: `ack for ${entry.id} refused: machine ${entry.to} is not registered here, its signature cannot be checked` };
  }
  const checked = verifyAppMessageAck(ack, { addresseePublicKey: key, expectedMessageId: entry.id });
  if (!checked.ok) {
    return { outcome: 'refused', state, message: checked.message };
  }
  if (ack.body.by !== entry.to || ack.body.origin !== entry.message.body.origin) {
    return { outcome: 'refused', state, message: `ack for ${entry.id} refused: it names signer ${ack.body.by} and origin ${ack.body.origin}, the message was sent to ${entry.to} by ${entry.message.body.origin}` };
  }
  return { outcome: 'acked', state: removeFromOutbox(state, [id as string]), entry };
}

export function assertOutboxState(raw: unknown): OutboxState {
  const o = raw as { v?: unknown; entries?: unknown } | null;
  if (typeof o !== 'object' || o === null || o.v !== 1 || typeof o.entries !== 'object' || o.entries === null || Array.isArray(o.entries)) {
    throw new Error('unexpected shape');
  }
  for (const [id, e] of Object.entries(o.entries)) {
    const x = e as Partial<OutboxEntry> | null;
    const ok = typeof x === 'object' && x !== null && x.id === id && typeof x.to === 'string' && typeof x.topic === 'string' && Number.isSafeInteger(x.notAfter) && Number.isSafeInteger(x.attempts) && typeof x.message === 'object' && x.message !== null && (x.message as SignedAppMessage).body?.id === id;
    if (!ok) {
      throw new Error(`bad entry for ${id}`);
    }
  }
  return o as OutboxState;
}
