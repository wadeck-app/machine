import {
  APP_MESSAGE_DOMAIN,
  APP_MESSAGE_ID_PATTERN,
  APP_MESSAGE_MAX_BYTES,
  APP_MESSAGE_MAX_LIFETIME_SECONDS,
  TOPIC_PATTERN,
  type AppMessageBody,
  type AppMessageFailure,
} from './appMessage.js';
import { canonicalize, type Json } from './canonical.js';
import { checkCarriedDocument, CARRY_NOT_CARRIED_KINDS, CARRY_PROTECTED_KINDS, type CarryCaps, type CarryContext, type CarryEnvelopeCheck, type CarryStoreOptions } from './carry.js';
import { DOCUMENT_SKEW_SECONDS, UUID_V4 } from './document.js';
import { NOT_YET_VALID_LEEWAY_SECONDS } from './clockSkew.js';
import { verifyDocument as verifySigned } from './signed.js';

// A carrier holds an `app-message` for an offline addressee (distributed-mode.md 6.1 'Offline outbox', carriers.md D-C25). Pure: no I/O, no clock, no network.
// - The message is signed by the ORIGIN MACHINE key (not the admin key): the carrier checks that signature against the registration it holds for the origin
//   (injected `resolveOrigin`), never decrypts the payload (it has no key for it) and cannot alter it (one changed byte breaks the origin signature).
// - It is an unprotected, first-evicted kind: any registered machine may send one, so it never pushes out an admin document.
// - It grants nothing and is not executed here: the right of (origin, topic) is the addressee's decision (hard rules 3 and 4).

export const CARRY_APP_MESSAGE_KIND = 'app-message';

/**
 * Messages one origin may have held by ONE carrier at a time (default 16; the bounds of the whole store stay 32 per addressee, 256 documents, 4 MiB). Injected
 * as `maxPerOrigin` of `carryAppMessageOptions`, so a deployment or a test can lower or raise it.
 */
export const CARRY_APP_MESSAGE_MAX_PER_ORIGIN = 16;

export interface CarryAppMessageInput {
  /** The registered identity key of a machine (and its serial), or undefined when this carrier holds no registration for it. */
  resolveOrigin: (uuid: string) => { publicKey: string; serial: number } | undefined;
  isRevoked?: (uuid: string, serial: number) => boolean;
  /** Overrides `CARRY_APP_MESSAGE_MAX_PER_ORIGIN`. */
  maxPerOrigin?: number;
  /** Other bounds of the store (`perOrigin` is set by `maxPerOrigin`). */
  caps?: Omit<CarryCaps, 'perOrigin'>;
}

type Fail = { ok: false; reason: AppMessageFailure; message: string };
const fail = (reason: AppMessageFailure, message: string): Fail => ({ ok: false, reason, message });
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const BODY_KEYS = ['v', 'id', 'origin', 'to', 'topic', 'issuedAt', 'notAfter', 'payload'];

/** True when the document has the shape of an app-message (an `origin` and no admin `kind`): which check applies. */
export const looksLikeAppMessage = (document: unknown): boolean => isObject(document) && isObject(document['body']) && 'origin' in document['body'] && !('kind' in document['body']);

/**
 * What a carrier can prove about an app-message without opening it: shape, size, id in the origin's id space, origin registered and not revoked, origin
 * signature, addressee named (a uuid), time window (same skew as the addressee), lifetime, payload is one sealed blob. The payload is never read.
 */
export function checkCarriedAppMessage(document: unknown, ctx: CarryContext, input: Pick<CarryAppMessageInput, 'resolveOrigin' | 'isRevoked'>): CarryEnvelopeCheck {
  if (!isObject(document) || typeof document['signature'] !== 'string' || !isObject(document['body'])) {
    return fail('malformed', 'app-message refused: it is not a signed message ({ body, signature })');
  }
  let size: number;
  try {
    size = canonicalize(document as unknown as Json).length;
  } catch {
    return fail('malformed', 'app-message refused: it cannot be serialized');
  }
  if (size > APP_MESSAGE_MAX_BYTES) {
    return fail('too-large', `app-message refused: ${size} bytes, the limit is ${APP_MESSAGE_MAX_BYTES} bytes. Nothing was read from it`);
  }
  const b = document['body'];
  const keys = Object.keys(b);
  if (b['v'] !== 1 || keys.length !== BODY_KEYS.length || !BODY_KEYS.every((k) => keys.includes(k))) {
    return fail('malformed', 'app-message refused: unknown version or unexpected fields (the sender may run a newer build: `machine cli update`)');
  }
  if (typeof b['id'] !== 'string' || !APP_MESSAGE_ID_PATTERN.test(b['id']) || typeof b['origin'] !== 'string' || typeof b['to'] !== 'string' || typeof b['topic'] !== 'string' || !TOPIC_PATTERN.test(b['topic'])) {
    return fail('malformed', 'app-message refused: bad id, origin, addressee or topic');
  }
  if (!UUID_V4.test(b['origin']) || !UUID_V4.test(b['to']) || !b['id'].startsWith(`${b['origin']}:`)) {
    return fail('malformed', `app-message refused: the addressee must be a machine uuid and the id must start with the origin uuid (${b['origin']}): an origin cannot use another machine's id space`);
  }
  if (!Number.isSafeInteger(b['issuedAt']) || !Number.isSafeInteger(b['notAfter'])) {
    return fail('malformed', `app-message ${b['id']} refused: issuedAt and notAfter must be whole seconds`);
  }
  const body = b as unknown as AppMessageBody;
  const origin = input.resolveOrigin(body.origin);
  if (origin === undefined) {
    return fail('unknown-origin', `app-message ${body.id} refused: machine ${body.origin} is not registered on this carrier (it is not part of this network, or this machine misses its registration)`);
  }
  if (input.isRevoked?.(body.origin, origin.serial) === true) {
    return fail('revoked', `app-message ${body.id} refused: machine ${body.origin} is revoked`);
  }
  if (!verifySigned(APP_MESSAGE_DOMAIN, body as unknown as Json, origin.publicKey, document['signature'])) {
    return fail('bad-signature', `app-message ${body.id} has an invalid signature: it was altered or not signed by the key registered for machine ${body.origin}`);
  }
  if (ctx.now + Math.max(DOCUMENT_SKEW_SECONDS, NOT_YET_VALID_LEEWAY_SECONDS) < body.issuedAt) {
    return fail('not-yet-valid', `app-message ${body.id} is dated ${new Date(body.issuedAt * 1000).toISOString()}, in the future: check the clocks of this machine and of ${body.origin}`);
  }
  if (ctx.now - DOCUMENT_SKEW_SECONDS > body.notAfter) {
    return fail('expired', `app-message ${body.id} expired at ${new Date(body.notAfter * 1000).toISOString()}: the sender must send it again, or check the clock of this machine`);
  }
  if (body.notAfter <= body.issuedAt || body.notAfter - body.issuedAt > APP_MESSAGE_MAX_LIFETIME_SECONDS) {
    return fail('lifetime-too-long', `app-message ${body.id} refused: its lifetime must be positive and at most 30 days (${APP_MESSAGE_MAX_LIFETIME_SECONDS} s)`);
  }
  const payload = body.payload as unknown;
  if (!isObject(payload) || typeof payload['sealed'] !== 'string' || Object.keys(payload).length !== 1) {
    return fail('not-sealed', `app-message ${body.id} refused: its payload is not sealed (plaintext): a carrier could read it, so it is never held. The sender runs a build that does not seal: \`machine cli update\` there`);
  }
  return { ok: true, kind: CARRY_APP_MESSAGE_KIND, to: body.to, id: body.id, issuedAt: body.issuedAt, expiresAt: body.notAfter, size: Buffer.byteLength(JSON.stringify(document)), origin: body.origin };
}

/**
 * The `CarryStore` options that make a store hold app-messages next to admin documents: the envelope check dispatches by shape (app-message above, anything
 * else `checkCarriedDocument`), `app-message` is the expendable kind, the admin protected and not-carried kinds are unchanged, and `perOrigin` is set.
 * Spread it into `new CarryStore({ isKnownAddressee, now, ...carryAppMessageOptions({ resolveOrigin, isRevoked }) })`.
 */
export function carryAppMessageOptions(input: CarryAppMessageInput): Required<Pick<CarryStoreOptions, 'verifyEnvelope' | 'kindRules' | 'caps'>> {
  const maxPerOrigin = input.maxPerOrigin ?? CARRY_APP_MESSAGE_MAX_PER_ORIGIN;
  if (!Number.isSafeInteger(maxPerOrigin) || maxPerOrigin < 1) {
    throw new Error(`carry: maxPerOrigin must be a whole number of at least 1, got ${maxPerOrigin}`);
  }
  return {
    verifyEnvelope: (document, ctx) => {
      if (!looksLikeAppMessage(document)) {
        return checkCarriedDocument(document, ctx);
      }
      return checkCarriedAppMessage(document, ctx, input);
    },
    kindRules: { protected: CARRY_PROTECTED_KINDS, notCarried: CARRY_NOT_CARRIED_KINDS, expendable: [CARRY_APP_MESSAGE_KIND] },
    caps: { ...input.caps, perOrigin: maxPerOrigin },
  };
}
