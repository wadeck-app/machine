import { assertEnvelopeHeader, type AdminKeyEnvelope } from './adminKey.js';

// WP1 of admin-key-distribution.md (decision 177): the checks that run on an encrypted admin key copy BEFORE it is stored on a machine, whatever
// carries it (the approval of an enrollment today, a document later). Pure: no file, no passphrase, no secret is read or printed. The ciphertext,
// salt and iv are never put in an error (hard rule 8): a message names the field and the fix only.

/** The largest copy accepted, as compact JSON (a real file is about 0.4 KiB: the room is for a hint and a future field, not for a payload). */
export const ADMIN_KEY_COPY_MAX_BYTES = 2048;

const TOP_KEYS = ['v', 'publicKey', 'hint', 'kdf', 'cipher', 'ciphertext'];
const KDF_KEYS = ['name', 'iterations', 'salt'];
const CIPHER_KEYS = ['name', 'iv'];
const BASE64URL = /^[A-Za-z0-9_-]+$/;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function assertKeys(value: Record<string, unknown>, allowed: string[], where: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      throw new Error(`admin key copy: unknown field "${where}${key}": it may come from a newer version of machine (update machine) or from a file that is not an admin key file`);
    }
  }
}

/**
 * Verify an encrypted admin key copy against the admin public key PINNED on the receiving machine (or carried by the approval being confirmed).
 * Returns the envelope unchanged when it is acceptable; throws with the cause and the fix otherwise. It proves the file is well formed and claims
 * the right key, NOT that the passphrase opens it: only an unlock proves that.
 */
export function checkAdminKeyCopy(raw: unknown, pinnedPublicKey: string): AdminKeyEnvelope {
  if (!isObject(raw)) {
    throw new Error('admin key copy: not an admin key file (expected the JSON object `machine admin init` writes in _secrets_/admin.key.json); copy the file again from the machine that holds it');
  }
  const size = Buffer.byteLength(JSON.stringify(raw));
  if (size > ADMIN_KEY_COPY_MAX_BYTES) {
    throw new Error(`admin key copy: larger than ${ADMIN_KEY_COPY_MAX_BYTES} bytes (${size}): a real admin key file is about 400 bytes, so this is not one; nothing was stored`);
  }
  assertKeys(raw, TOP_KEYS, '');
  if (isObject(raw.kdf)) {
    assertKeys(raw.kdf, KDF_KEYS, 'kdf.');
  }
  if (isObject(raw.cipher)) {
    assertKeys(raw.cipher, CIPHER_KEYS, 'cipher.');
  }
  const envelope = raw as unknown as AdminKeyEnvelope;
  // Version, hint, kdf and cipher names, iteration bounds, salt and iv sizes: the same function the unlock runs before it derives a key.
  assertEnvelopeHeader(envelope);
  if (typeof envelope.ciphertext !== 'string' || !BASE64URL.test(envelope.ciphertext) || Buffer.from(envelope.ciphertext, 'base64url').length < 17) {
    throw new Error('admin key file: ciphertext is missing or malformed (it must be base64url holding at least the 16-byte tag); copy the file again from the machine that holds it');
  }
  if (typeof envelope.publicKey !== 'string' || envelope.publicKey.length === 0) {
    throw new Error('admin key file: publicKey is missing or malformed; copy the file again from the machine that holds it');
  }
  if (envelope.publicKey !== pinnedPublicKey) {
    throw new Error('admin key copy: the file holds another admin key than the one pinned here: it belongs to another network and was not stored. Copy admin.key.json from the machine that created this network\'s admin key');
  }
  return envelope;
}

/** The same checks on the TEXT of a key file: the size cap applies before the text is parsed, a parse error says so. */
export function parseAdminKeyCopyText(text: string, pinnedPublicKey: string): AdminKeyEnvelope {
  const bytes = Buffer.byteLength(text);
  if (bytes > ADMIN_KEY_COPY_MAX_BYTES) {
    throw new Error(`admin key copy: larger than ${ADMIN_KEY_COPY_MAX_BYTES} bytes (${bytes}): a real admin key file is about 400 bytes, so this is not one; nothing was read further`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('admin key copy: not valid JSON: the file is damaged or is not an admin key file; copy it again from the machine that holds it');
  }
  return checkAdminKeyCopy(parsed, pinnedPublicKey);
}
