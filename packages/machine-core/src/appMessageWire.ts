import type { SignedAppMessage, SignedAppMessageAck } from './appMessage.js';
import { printable } from './requests.js';

// The wire of a DIRECT app-message (distributed-mode.md plan step 6): one `app-message` frame over the authenticated peer session, one answer. Pure.
// - The ack is the SIGNED object of appMessage.ts: only `handled` and `duplicate` carry one. `in-doubt` (P-4 b) and `not-allowed` are NOT acknowledgements:
//   the sender keeps the message.
// - The answer comes from a peer: strict parse, bounded printable text.

export const APP_MESSAGE_FRAME_TYPE = 'app-message';
export const APP_MESSAGE_ANSWER_TYPE = 'app-message-ack';
export const APP_MESSAGE_ANSWER_TEXT_MAX = 597;

export type AppMessageStatus = 'handled' | 'duplicate' | 'not-allowed' | 'in-doubt';

export function appMessageFrame(message: SignedAppMessage): { type: 'app-message'; message: SignedAppMessage } {
  return { type: APP_MESSAGE_FRAME_TYPE, message };
}

export type AppMessageAnswerParsed =
  | { kind: 'acked'; status: 'handled' | 'duplicate'; ack: SignedAppMessageAck }
  | { kind: 'not-acked'; status: 'not-allowed' | 'in-doubt'; message: string }
  | { kind: 'refused'; reason: string; message: string }
  | { kind: 'peer-too-old'; message: string }
  | { kind: 'invalid'; message: string };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown, fallback: string): string => (typeof v === 'string' && v.length > 0 ? printable(v, APP_MESSAGE_ANSWER_TEXT_MAX) : fallback);
const invalid = (why: string): AppMessageAnswerParsed => ({ kind: 'invalid', message: `the peer answered something that is not an app-message answer (${why}): it runs an incompatible version; run \`machine cli update\` on both machines` });

/** Reads the answer to `appMessageFrame`. The signature of an ack is NOT checked here (the outbox does it with the key registered for the addressee). */
export function parseAppMessageAnswer(answer: unknown, expectedId: string): AppMessageAnswerParsed {
  if (!isObject(answer)) {
    return invalid('not an object');
  }
  if (answer['type'] === 'refused') {
    const reason = typeof answer['reason'] === 'string' ? printable(answer['reason'], 40) : 'refused';
    if (reason === 'unknown-message') {
      return { kind: 'peer-too-old', message: 'the peer does not understand app-messages (its build is older than this one): run `machine cli update` ON the peer, then send again. The message stays in the outbox' };
    }
    return { kind: 'refused', reason, message: text(answer['message'], 'the peer refused the message') };
  }
  if (answer['type'] !== APP_MESSAGE_ANSWER_TYPE) {
    return invalid(`type ${typeof answer['type'] === 'string' ? printable(answer['type'], 40) : 'missing'}`);
  }
  if (answer['id'] !== expectedId) {
    return invalid('it answers another message');
  }
  const status = answer['status'];
  if (status === 'handled' || status === 'duplicate') {
    const ack = answer['ack'];
    if (!isObject(ack)) {
      return invalid(`status ${status} without a signed ack`);
    }
    return { kind: 'acked', status, ack: ack as unknown as SignedAppMessageAck };
  }
  if (status === 'in-doubt') {
    return { kind: 'not-acked', status, message: text(answer['message'], 'the peer recorded this message but may not have finished handling it: it will not run it again') };
  }
  if (status === 'not-allowed') {
    const cause = text(answer['cause'], 'the peer does not allow this topic from this machine');
    const fix = typeof answer['fix'] === 'string' ? ` Fix, on the admin machine: \`${printable(answer['fix'], 200)}\`` : '';
    return { kind: 'not-acked', status, message: `${cause}.${fix}` };
  }
  return invalid(`status ${typeof status === 'string' ? printable(status, 40) : 'missing'}`);
}

/** `app-message` frames accepted per peer and minute (the rest is refused before any parsing). */
export const MAX_APP_MESSAGES_PER_MINUTE = 120;

/** What a receiver answers to `appMessageFrame`; a refusal of any other cause is the usual `refused` answer. */
export type AppMessageAnswer =
  | { type: 'app-message-ack'; id: string; status: 'handled' | 'duplicate'; ack: SignedAppMessageAck }
  | { type: 'app-message-ack'; id: string; status: 'not-allowed'; cause: string; fix: string }
  | { type: 'app-message-ack'; id: string; status: 'in-doubt'; message: string };
