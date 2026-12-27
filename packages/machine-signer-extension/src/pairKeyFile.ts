import { MAX_ITERATIONS, MAX_KEY_FILE_CHARS, MIN_ITERATIONS, decodeBase64urlAny, decodeBase64urlStrict, keyId } from '@wadeck-app/machine-webcrypto';

// What the extension checks on the encrypted admin key file a page offers in a pair message, BEFORE any window opens and WITHOUT the passphrase: the size, the
// envelope shape and the public key written in its header. The key id is computed here from that public key (never read from the page). The passphrase later proves
// the header (unlockAdminKey authenticates it against the private key). A refusal never repeats a byte of the file.

export type KeyFileInspection = { ok: true; publicKey: string; keyId: string } | { ok: false; code: 'bad-key-file' | 'key-file-too-large'; message: string };

const where = 'the page must send the encrypted admin key file of this machine (`admin.key.json`, written by `machine admin init`)';

export async function inspectKeyFile(text: string): Promise<KeyFileInspection> {
  if (text.length > MAX_KEY_FILE_CHARS) {
    return { ok: false, code: 'key-file-too-large', message: `the key file the page sent is above 64 KiB, so it is not an admin key file: ${where}. Nothing was paired. Press Pair again after updating the machine module` };
  }
  const bad = (why: string): KeyFileInspection => ({ ok: false, code: 'bad-key-file', message: `the key file the page sent is not an encrypted admin key file (${why}): ${where}. Nothing was paired. Reload the machine page, then press Pair again` });
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return bad('not JSON text');
  }
  const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  if (!isObject(parsed)) {
    return bad('not a JSON object');
  }
  if (parsed.v !== 1 && parsed.v !== 2) {
    return bad('unsupported version');
  }
  if (!isObject(parsed.kdf) || !isObject(parsed.cipher)) {
    return bad('the kdf and cipher parts are missing');
  }
  // The same bounds as unlockAdminKey, checked here so that no value of the page ever reaches a message of the popup and no derivation of a hostile cost starts.
  if (parsed.kdf.name !== 'pbkdf2-sha256' || parsed.cipher.name !== 'aes-256-gcm') {
    return bad('unknown kdf or cipher');
  }
  const iterations = parsed.kdf.iterations;
  if (typeof iterations !== 'number' || !Number.isSafeInteger(iterations) || iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) {
    return bad('the kdf iterations are out of range');
  }
  try {
    decodeBase64urlStrict(parsed.kdf.salt as string, 16, 'kdf salt');
    decodeBase64urlStrict(parsed.cipher.iv as string, 12, 'cipher iv');
    if (typeof parsed.ciphertext !== 'string' || decodeBase64urlAny(parsed.ciphertext, 'ciphertext').length < 17) {
      throw new Error('short');
    }
  } catch {
    return bad('the salt, iv or ciphertext is missing or malformed');
  }
  if (parsed.hint !== undefined && (typeof parsed.hint !== 'string' || !/^[\x20-\x7e]{1,80}$/.test(parsed.hint))) {
    return bad('the hint is malformed');
  }
  if (typeof parsed.publicKey !== 'string') {
    return bad('the public key is missing');
  }
  try {
    decodeBase64urlStrict(parsed.publicKey, 32, 'public key');
  } catch {
    return bad('the public key is malformed');
  }
  return { ok: true, publicKey: parsed.publicKey, keyId: await keyId(parsed.publicKey) };
}
