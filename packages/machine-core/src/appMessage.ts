import { createHash, randomBytes } from 'node:crypto';
import { canonicalize, type Json } from './canonical.js';
import { DOCUMENT_RETENTION_SECONDS, DOCUMENT_SKEW_SECONDS, UUID_V4 } from './document.js';
import { NOT_YET_VALID_LEEWAY_SECONDS } from './clockSkew.js';
import { openSealed, sealTo } from './seal.js';
import { signDocument, verifyDocument as verifySigned } from './signed.js';
import { LOG_COMMAND_TOPICS } from './messageRights.js';

// The `app-message` envelope (distributed-mode.md 6.1, plan step 1). A message from a tool on one machine to a tool on another. Pure: no I/O, no clock, no store.
// - Signed by the ORIGIN MACHINE identity key (never the admin key): it proves WHO sent it, nothing more.
// - Sealed to the addressee (hard rule 11): the payload is one sealed blob, a clear payload is refused.
// - It never grants a right (hard rules 3 and 4): the receiver decides through an injected predicate on (origin, topic).
// - No payload and no secret in any error text (hard rule 8).

export const APP_MESSAGE_DOMAIN = 'machine/app-message/v1';
export const APP_MESSAGE_ACK_DOMAIN = 'machine/app-message-ack/v1';
/** The payload cap (bytes, before sealing). The spec table says 64 KiB for the handler envelope; this step uses the smaller 16 KiB asked for the first build. */
export const APP_MESSAGE_MAX_PAYLOAD_BYTES = 16 * 1024;
/** Whole signed message, sealed and encoded: a payload at the cap plus the envelope fits, anything above is refused before it is parsed further. */
export const APP_MESSAGE_MAX_BYTES = 32 * 1024;
/**
 * The cap of the log topics that carry commands (`LOG_COMMAND_TOPICS`), and of their whole signed message. The protocol ceiling: the settings of the log
 * (log-settings.json) stay under it. Far under the 1 MiB frame of the channel.
 */
export const LOG_MESSAGE_MAX_PAYLOAD_BYTES = 256 * 1024;
export const LOG_MESSAGE_MAX_BYTES = 384 * 1024;
const carriesCommands = (topic: unknown): boolean => (LOG_COMMAND_TOPICS as readonly unknown[]).includes(topic);
export const appMessagePayloadCap = (topic: unknown): number => (carriesCommands(topic) ? LOG_MESSAGE_MAX_PAYLOAD_BYTES : APP_MESSAGE_MAX_PAYLOAD_BYTES);
export const appMessageMaxBytes = (topic: unknown): number => (carriesCommands(topic) ? LOG_MESSAGE_MAX_BYTES : APP_MESSAGE_MAX_BYTES);
/** Same as documents: nothing travels or is kept longer. */
export const APP_MESSAGE_MAX_LIFETIME_SECONDS = DOCUMENT_RETENTION_SECONDS;
export const APP_MESSAGE_DEFAULT_LIFETIME_SECONDS = 24 * 3600;
export const TOPIC_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const RANDOM_PART = /^[A-Za-z0-9_-]{22}$/;
export const APP_MESSAGE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}:[A-Za-z0-9_-]{22}$/;

export interface AppMessageBody {
  v: 1;
  /** `<origin uuid>:<22 chars of base64url>` (128 bits). */
  id: string;
  /** UUID of the sending machine: the signer. */
  origin: string;
  /** UUID of the ONE machine this message is for. */
  to: string;
  /** Clear on purpose (routing, rights, audit): never put data in it. */
  topic: string;
  issuedAt: number;
  notAfter: number;
  payload: { sealed: string };
}

export interface SignedAppMessage {
  body: AppMessageBody;
  signature: string;
}

/** A sealed payload opens only for this origin, addressee, id and topic. */
export function appMessageSealContext(origin: string, to: string, id: string, topic: string): string {
  return `app-message-payload:v1:${origin}:${to}:${id}:${topic}`;
}

/** The id of a message: the same idempotency key from the same origin always gives the same id (the key is hashed, never sent); no key gives a random one. */
export function newAppMessageId(origin: string, idempotencyKey?: string): string {
  const raw = idempotencyKey === undefined ? randomBytes(16) : createHash('sha256').update(`machine/app-message-id/v1\0${origin}\0${idempotencyKey}`).digest().subarray(0, 16);
  return `${origin}:${Buffer.from(raw).toString('base64url')}`;
}

export interface BuildAppMessageInput {
  origin: string;
  originPrivateKeyPkcs8: Uint8Array;
  to: string;
  /** Identity public key of the addressee: the payload is sealed to it. */
  recipientIdentityPublicKey: string;
  topic: string;
  payload: Uint8Array;
  now: number;
  lifetimeSeconds?: number;
  idempotencyKey?: string;
}

export function buildAppMessage(input: BuildAppMessageInput): SignedAppMessage {
  if (!UUID_V4.test(input.origin) || !UUID_V4.test(input.to)) {
    throw new Error('app-message: origin and addressee must be machine uuids');
  }
  if (!TOPIC_PATTERN.test(input.topic)) {
    throw new Error(`app-message: topic must match ${TOPIC_PATTERN} (lower case letters, digits, '.', '_', '-', at most 64 characters)`);
  }
  const cap = appMessagePayloadCap(input.topic);
  if (input.payload.length > cap) {
    throw new Error(`app-message: payload is ${input.payload.length} bytes, the limit is ${cap} bytes (${cap / 1024} KiB): send a reference (an id) and let the receiver read the data, or split it`);
  }
  const lifetime = input.lifetimeSeconds ?? APP_MESSAGE_DEFAULT_LIFETIME_SECONDS;
  if (!Number.isSafeInteger(lifetime) || lifetime <= 0) {
    throw new Error('app-message: lifetime must be a positive whole number of seconds');
  }
  if (lifetime > APP_MESSAGE_MAX_LIFETIME_SECONDS) {
    throw new Error(`app-message: lifetime ${lifetime} s is above the limit of 30 days (${APP_MESSAGE_MAX_LIFETIME_SECONDS} s)`);
  }
  const id = newAppMessageId(input.origin, input.idempotencyKey);
  const sealed = sealTo(input.recipientIdentityPublicKey, input.payload, appMessageSealContext(input.origin, input.to, id, input.topic));
  const body: AppMessageBody = { v: 1, id, origin: input.origin, to: input.to, topic: input.topic, issuedAt: input.now, notAfter: input.now + lifetime, payload: { sealed } };
  return { body, signature: signDocument(APP_MESSAGE_DOMAIN, body as unknown as Json, input.originPrivateKeyPkcs8) };
}

export type AppMessageFailure =
  | 'malformed'
  | 'too-large'
  /** The payload is not one sealed blob (hard rule 11). */
  | 'not-sealed'
  | 'unknown-origin'
  | 'revoked'
  | 'bad-signature'
  | 'wrong-recipient'
  | 'not-yet-valid'
  | 'expired'
  | 'lifetime-too-long'
  | 'not-allowed'
  | 'cannot-open';

export interface AppMessageVerifyContext {
  /** UUID of the machine verifying: the message must be addressed to it. */
  selfUuid: string;
  /** Identity private key (PKCS8) of the addressee: opens the sealed payload. */
  identityPrivateKeyPkcs8: Uint8Array;
  /** Epoch seconds, from the verifying machine's own clock. */
  now: number;
  skewSeconds?: number;
  /** The registered identity key of a machine (and its serial), or undefined when this machine does not know it. */
  resolveOrigin: (uuid: string) => { publicKey: string; serial: number } | undefined;
  isRevoked?: (uuid: string, serial: number) => boolean;
  /** The receiver's own authorization of (origin, topic), from its admin-signed rights: the message itself grants nothing. */
  isAllowed: (origin: string, topic: string) => boolean;
}

export type AppMessageResult =
  | { ok: true; id: string; origin: string; topic: string; issuedAt: number; notAfter: number; payload: Uint8Array }
  | { ok: false; reason: AppMessageFailure; message: string };

const fail = (reason: AppMessageFailure, message: string): AppMessageResult => ({ ok: false, reason, message });
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const BODY_KEYS = ['v', 'id', 'origin', 'to', 'topic', 'issuedAt', 'notAfter', 'payload'];

/**
 * Order: shape, size, id, origin known and not revoked, signature, addressee, time window, lifetime, right of (origin, topic), opening of the payload,
 * payload cap. The right predicate runs only after the signature is proven (no oracle for forged junk). Nothing is executed here.
 */
export function verifyAppMessage(signed: unknown, ctx: AppMessageVerifyContext): AppMessageResult {
  if (!isObject(signed) || typeof signed.signature !== 'string' || !isObject(signed.body)) {
    return fail('malformed', 'app-message refused: it is not a signed message ({ body, signature })');
  }
  let size: number;
  try {
    size = canonicalize(signed as unknown as Json).length;
  } catch {
    return fail('malformed', 'app-message refused: it cannot be serialized');
  }
  // the claimed topic picks the bound; the signature below proves that claim
  const limit = appMessageMaxBytes(signed.body['topic']);
  if (size > limit) {
    return fail('too-large', `app-message refused: ${size} bytes, the limit is ${limit} bytes. Nothing was read from it`);
  }
  const b = signed.body;
  const keys = Object.keys(b);
  if (b.v !== 1 || keys.length !== BODY_KEYS.length || !BODY_KEYS.every((k) => keys.includes(k))) {
    return fail('malformed', 'app-message refused: unknown version or unexpected fields (the sender may run a newer build: `machine cli update`)');
  }
  if (typeof b.id !== 'string' || !APP_MESSAGE_ID_PATTERN.test(b.id) || typeof b.origin !== 'string' || typeof b.to !== 'string' || typeof b.topic !== 'string' || !TOPIC_PATTERN.test(b.topic)) {
    return fail('malformed', 'app-message refused: bad id, origin, addressee or topic');
  }
  if (!UUID_V4.test(b.origin) || !UUID_V4.test(b.to) || !b.id.startsWith(`${b.origin}:`) || !RANDOM_PART.test(b.id.slice(b.origin.length + 1))) {
    return fail('malformed', `app-message refused: the id must start with the origin uuid (${b.origin}): an origin cannot use another machine's id space`);
  }
  if (!Number.isSafeInteger(b.issuedAt) || !Number.isSafeInteger(b.notAfter)) {
    return fail('malformed', `app-message ${b.id} refused: issuedAt and notAfter must be whole seconds`);
  }
  const body = b as unknown as AppMessageBody;
  const origin = ctx.resolveOrigin(body.origin);
  if (origin === undefined) {
    return fail('unknown-origin', `app-message ${body.id} refused: machine ${body.origin} is not registered on this machine (it is not part of this network, or this machine misses its registration)`);
  }
  if (ctx.isRevoked?.(body.origin, origin.serial) === true) {
    return fail('revoked', `app-message ${body.id} refused: machine ${body.origin} is revoked`);
  }
  if (!verifySigned(APP_MESSAGE_DOMAIN, body as unknown as Json, origin.publicKey, signed.signature)) {
    return fail('bad-signature', `app-message ${body.id} has an invalid signature: it was altered or not signed by the key registered for machine ${body.origin}`);
  }
  if (body.to !== ctx.selfUuid) {
    return fail('wrong-recipient', `app-message ${body.id} is addressed to machine ${body.to}, not to this machine (${ctx.selfUuid})`);
  }
  const skew = ctx.skewSeconds ?? DOCUMENT_SKEW_SECONDS;
  if (ctx.now + Math.max(skew, NOT_YET_VALID_LEEWAY_SECONDS) < body.issuedAt) {
    return fail('not-yet-valid', `app-message ${body.id} is dated ${new Date(body.issuedAt * 1000).toISOString()}, in the future: check the clocks of this machine and of ${body.origin}`);
  }
  if (ctx.now - skew > body.notAfter) {
    return fail('expired', `app-message ${body.id} expired at ${new Date(body.notAfter * 1000).toISOString()}: the sender must send it again, or check the clock of this machine`);
  }
  if (body.notAfter <= body.issuedAt || body.notAfter - body.issuedAt > APP_MESSAGE_MAX_LIFETIME_SECONDS) {
    return fail('lifetime-too-long', `app-message ${body.id} refused: its lifetime must be positive and at most 30 days (${APP_MESSAGE_MAX_LIFETIME_SECONDS} s)`);
  }
  const payload: unknown = body.payload;
  if (!isObject(payload) || typeof payload.sealed !== 'string' || Object.keys(payload).length !== 1) {
    return fail('not-sealed', `app-message ${body.id} refused: its payload is not sealed to this machine (plaintext): the relay or a carrier could read it, so it is never accepted. The sender runs a build that does not seal: \`machine cli update\` there`);
  }
  if (!ctx.isAllowed(body.origin, body.topic)) {
    return fail(
      'not-allowed',
      `app-message ${body.id} refused: machine ${body.origin} may not send the topic ${body.topic} to this machine. A message grants no right: the admin allows it with \`machine admin message-rights allow ${body.topic} ${body.origin} ${body.to}\``,
    );
  }
  let opened: Uint8Array;
  try {
    opened = openSealed(ctx.identityPrivateKeyPkcs8, payload.sealed, appMessageSealContext(body.origin, body.to, body.id, body.topic));
  } catch {
    return fail('cannot-open', `app-message ${body.id} refused: its payload does not open with this machine's key (sealed to another machine, altered, or sealed for another origin, topic or id)`);
  }
  const cap = appMessagePayloadCap(body.topic);
  if (opened.length > cap) {
    return fail('too-large', `app-message ${body.id} refused: its payload is ${opened.length} bytes, the limit is ${cap} bytes`);
  }
  return { ok: true, id: body.id, origin: body.origin, topic: body.topic, issuedAt: body.issuedAt, notAfter: body.notAfter, payload: opened };
}

// ---- ack: the addressee's signed receipt, verifiable by the origin alone ----

export interface AppMessageAckBody {
  v: 1;
  messageId: string;
  /** The origin of the acknowledged message (the machine that keeps it in its outbox). */
  origin: string;
  /** The addressee: the signer. */
  by: string;
  at: number;
}

export interface SignedAppMessageAck {
  body: AppMessageAckBody;
  signature: string;
}

/** Sent only AFTER the message was verified and recorded (handled or deduplicated): an ack means "will never be asked again", not "the handler succeeded". */
export function signAppMessageAck(body: Omit<AppMessageAckBody, 'v'>, addresseePrivateKeyPkcs8: Uint8Array): SignedAppMessageAck {
  const full: AppMessageAckBody = { v: 1, messageId: body.messageId, origin: body.origin, by: body.by, at: body.at };
  return { body: full, signature: signDocument(APP_MESSAGE_ACK_DOMAIN, full as unknown as Json, addresseePrivateKeyPkcs8) };
}

export type AppMessageAckResult = { ok: true } | { ok: false; reason: 'malformed' | 'bad-signature' | 'wrong-message'; message: string };

export function verifyAppMessageAck(signed: unknown, ctx: { addresseePublicKey: string; expectedMessageId: string }): AppMessageAckResult {
  if (!isObject(signed) || typeof signed.signature !== 'string' || !isObject(signed.body)) {
    return { ok: false, reason: 'malformed', message: 'ack refused: it is not a signed ack ({ body, signature })' };
  }
  const b = signed.body;
  if (b.v !== 1 || typeof b.messageId !== 'string' || typeof b.origin !== 'string' || typeof b.by !== 'string' || !Number.isSafeInteger(b.at) || Object.keys(b).length !== 5) {
    return { ok: false, reason: 'malformed', message: 'ack refused: unexpected fields' };
  }
  if (!verifySigned(APP_MESSAGE_ACK_DOMAIN, b as unknown as Json, ctx.addresseePublicKey, signed.signature)) {
    return { ok: false, reason: 'bad-signature', message: `ack for ${b.messageId} has an invalid signature: it was altered or not signed by the key registered for the addressee` };
  }
  if (b.messageId !== ctx.expectedMessageId) {
    return { ok: false, reason: 'wrong-message', message: `ack is for message ${b.messageId}, not for ${ctx.expectedMessageId}` };
  }
  return { ok: true };
}
