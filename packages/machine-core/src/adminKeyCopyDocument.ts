import { createHash } from 'node:crypto';
import { checkAdminKeyCopy } from './adminKeyCopy.js';
import type { AdminKeyEnvelope } from './adminKey.js';
import { canonicalize, type Json } from './canonical.js';
import { buildDocument, type SignedDocument } from './document.js';
import { tryKeyId } from './keys.js';
import { signDocument, verifyDocument as verifySigned } from './signed.js';

// WP3 of admin-key-distribution.md (decision 177): the payload of an `admin-key-copy` document. An encrypted copy of the admin key file travels ONLY inside a
// document signed by the admin key (threat-model.md hard rule 4), sealed to the addressee (hard rule 11) like every kind. The inner signature has its own domain,
// so a signature made for a policy or a registration never verifies as a copy. Pure: no I/O, no passphrase; the file stays encrypted.

/** Signature domain of the inner body of an admin key copy. */
export const ADMIN_KEY_COPY_DOMAIN = 'machine/admin-key-copy/v1';

/**
 * How long a copy document lives. A copy is delivered when the sender chooses to, and a pending copy needs a human: seven days is long enough for a machine that
 * sleeps, short enough that a stale copy in an inbox does not linger. (The spec says "expiry like every kind": the value is mine, not decided there.)
 */
export const ADMIN_KEY_COPY_LIFETIME_SECONDS = 7 * 86_400;

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export interface AdminKeyCopyBody {
  v: 1;
  /** UUID of the ONE machine this copy is for (also the `to` of the envelope: a payload cannot be moved to another addressee). */
  to: string;
  /** UUID of the machine that sent it (null when the sender has no identity): shown to the human who accepts, never trusted for anything else. */
  from: string | null;
  /** The key id of the admin key: the one the pin of the addressee holds. */
  adminKeyId: string;
  /** The encrypted admin key file, as it is on the sender (never re-encrypted here, never carrying a passphrase). */
  file: AdminKeyEnvelope;
}

export interface SignedAdminKeyCopy {
  body: AdminKeyCopyBody;
  signature: string;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function assertKeys(o: Record<string, unknown>, allowed: string[], where: string): void {
  for (const key of Object.keys(o)) if (!allowed.includes(key)) {
    throw new Error(`${where}: unknown field "${key}" (it may come from a newer version of machine: update machine)`);
  }
  for (const key of allowed) if (!(key in o)) {
    throw new Error(`${where}: missing field "${key}"`);
  }
}

/** Id of a copy document: stable for the addressee and the file, so a second send of the same file is idempotent, and a re-encrypted file is a new copy. */
export function adminKeyCopyDocumentId(to: string, file: AdminKeyEnvelope): string {
  const digest = createHash('sha256').update(canonicalize(file as unknown as Json), 'utf8').digest('hex');
  return createHash('sha256').update(`v2:admin-key-copy:${to}:${digest}`, 'utf8').digest().subarray(0, 16).toString('base64url');
}

/** The shape of the payload `{ body, signature }`, no key needed. The file is held to the shape and size rules of `checkAdminKeyCopy` (against its own public key). */
export function assertAdminKeyCopyPayload(payload: unknown): asserts payload is SignedAdminKeyCopy {
  if (!isObject(payload)) {
    throw new Error('document: the payload of an admin-key-copy document must be an object');
  }
  assertKeys(payload, ['body', 'signature'], 'document admin-key-copy payload');
  if (typeof payload.signature !== 'string' || payload.signature.length === 0) {
    throw new Error('document admin-key-copy payload: signature must be a text');
  }
  const body = payload.body;
  if (!isObject(body)) {
    throw new Error('document admin-key-copy payload: body must be an object');
  }
  assertKeys(body, ['v', 'to', 'from', 'adminKeyId', 'file'], 'document admin-key-copy body');
  if (body.v !== 1) {
    throw new Error(`document admin-key-copy body: unsupported version ${String(body.v)}: update machine`);
  }
  if (typeof body.to !== 'string' || !UUID_V4.test(body.to)) {
    throw new Error('document admin-key-copy body: to must be a lowercase version 4 UUID');
  }
  if (body.from !== null && (typeof body.from !== 'string' || !UUID_V4.test(body.from))) {
    throw new Error('document admin-key-copy body: from must be a lowercase UUID, or null when the sender has no identity');
  }
  if (typeof body.adminKeyId !== 'string' || body.adminKeyId.length === 0 || body.adminKeyId.length > 64) {
    throw new Error('document admin-key-copy body: adminKeyId must be a short text');
  }
  const file = body.file;
  if (!isObject(file) || typeof file.publicKey !== 'string') {
    throw new Error('document admin-key-copy body: file must be an encrypted admin key file');
  }
  checkAdminKeyCopy(file, file.publicKey);
}

export interface AdminKeyCopyInput {
  to: string;
  from: string | null;
  file: AdminKeyEnvelope;
  issuedAt: number;
  expiresAt: number;
  recipientIdentityPublicKey: string;
}

/** Admin side: the signed payload of a copy for `to`. The key id is derived from the file, so it cannot disagree with it. */
export function signAdminKeyCopy(input: Pick<AdminKeyCopyInput, 'to' | 'from' | 'file'>, adminPrivateKeyPkcs8: Uint8Array): SignedAdminKeyCopy {
  const adminKeyId = tryKeyId(input.file.publicKey);
  if (adminKeyId === undefined) {
    throw new Error('admin key copy: the file holds a public key that is not an admin key; nothing was signed');
  }
  const body: AdminKeyCopyBody = { v: 1, to: input.to, from: input.from, adminKeyId, file: input.file };
  return { body, signature: signDocument(ADMIN_KEY_COPY_DOMAIN, body as unknown as Json, adminPrivateKeyPkcs8) };
}

export type AdminKeyCopyCheck = { ok: true; copy: SignedAdminKeyCopy } | { ok: false; message: string };

/**
 * Receiver side, after the payload was opened: the inner signature (admin key, copy domain), the addressee, the key id and the file against the PINNED key. It proves the
 * file is well formed and is the pinned key's, NOT that any passphrase opens it.
 */
export function verifyAdminKeyCopy(payload: SignedAdminKeyCopy, ctx: { adminPublicKey: string; to: string }): AdminKeyCopyCheck {
  const { body } = payload;
  if (!verifySigned(ADMIN_KEY_COPY_DOMAIN, body as unknown as Json, ctx.adminPublicKey, payload.signature)) {
    return { ok: false, message: 'its inner signature is not the admin key pinned on this machine under the admin-key-copy domain: it was altered or not signed for a key copy' };
  }
  if (body.to !== ctx.to) {
    return { ok: false, message: `the copy inside is addressed to machine ${body.to}, not to the addressee ${ctx.to}` };
  }
  // The file first: a copy of another network's key is named as that, whatever key id it claims.
  try {
    checkAdminKeyCopy(body.file, ctx.adminPublicKey);
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
  if (body.adminKeyId !== tryKeyId(ctx.adminPublicKey)) {
    return { ok: false, message: `its key id ${JSON.stringify(body.adminKeyId)} is not the key id of the admin key pinned on this machine` };
  }
  return { ok: true, copy: payload };
}

/**
 * Admin side: the signed, sealed document of a copy for `to`. Refuses what no machine would accept (shape, size, lifetime) before anything is sealed. The id comes from
 * the addressee and the file, so sending the same file again is idempotent.
 */
export function buildAdminKeyCopyDocument(input: AdminKeyCopyInput, adminPrivateKeyPkcs8: Uint8Array): SignedDocument {
  const payload = signAdminKeyCopy(input, adminPrivateKeyPkcs8);
  return buildDocument(
    { kind: 'admin-key-copy', to: input.to, id: adminKeyCopyDocumentId(input.to, input.file), issuedAt: input.issuedAt, expiresAt: input.expiresAt, payload: payload as unknown as Json, recipientIdentityPublicKey: input.recipientIdentityPublicKey },
    adminPrivateKeyPkcs8,
  );
}

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

/** Length of the short code: 50 bits, far more than the 8 copies that can wait on a machine. */
export const ADMIN_KEY_COPY_SHORT_CODE_LENGTH = 10;

/**
 * What a person reads and types instead of the 22-character id (which holds - and _, so a double click stops in the middle): the first 10 characters of the lowercase
 * base32 of the same 16 hash bytes. Display only: the wire id is unchanged. An id that is not 22 base64url characters is hashed first (stable, never throws).
 */
export function adminKeyCopyShortCode(id: string): string {
  const bytes = /^[A-Za-z0-9_-]{22}$/.test(id) ? Buffer.from(id, 'base64url') : createHash('sha256').update(id, 'utf8').digest().subarray(0, 16);
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5 && out.length < ADMIN_KEY_COPY_SHORT_CODE_LENGTH) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  return out;
}
