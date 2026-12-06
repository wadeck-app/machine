import { describe, expect, it } from 'vitest';
import { ADMIN_KEY_COPY_MAX_BYTES, checkAdminKeyCopy, parseAdminKeyCopyText } from './adminKeyCopy.js';
import { decryptAdminKey, encryptAdminKey, MAX_ITERATIONS, MIN_ITERATIONS, type AdminKeyEnvelope } from './adminKey.js';
import { generateSigningKeyPair } from './keys.js';

// WP1 of admin-key-distribution.md: the shape and pin checks of an encrypted admin key copy, before anything is stored. Pure: no I/O, no passphrase.

const STRONG = 'correct horse battery staple 7391';
const pair = generateSigningKeyPair();
const plain = encryptAdminKey(pair, STRONG);
const withHint = encryptAdminKey(pair, STRONG, { hint: 'the staple phrase' });
const clone = (e: AdminKeyEnvelope): Record<string, any> => JSON.parse(JSON.stringify(e));

describe('checkAdminKeyCopy: accepted', () => {
  it('a version 1 file whose public key is the pinned one', () => {
    expect(checkAdminKeyCopy(plain, pair.publicKey)).toEqual(plain);
  });

  it('a version 2 file (with a hint)', () => {
    expect(checkAdminKeyCopy(withHint, pair.publicKey)).toEqual(withHint);
  });

  it('returns a copy that still opens with the passphrase (nothing was altered)', () => {
    const checked = checkAdminKeyCopy(clone(plain) as AdminKeyEnvelope, pair.publicKey);
    expect(decryptAdminKey(checked, STRONG).publicKey).toBe(pair.publicKey);
  });
});

describe('checkAdminKeyCopy: refused, each with the cause and the fix', () => {
  it('another public key than the pinned one: another network, never stored', () => {
    const other = generateSigningKeyPair().publicKey;
    expect(() => checkAdminKeyCopy(plain, other)).toThrow(/another admin key.*another network/s);
  });

  it('not an object', () => {
    for (const bad of [null, 'x', 3, [], undefined]) expect(() => checkAdminKeyCopy(bad, pair.publicKey)).toThrow(/not an admin key file/);
  });

  it('an unknown format version names the update', () => {
    expect(() => checkAdminKeyCopy({ ...clone(plain), v: 3 }, pair.publicKey)).toThrow(/version 3.*update machine/s);
  });

  it('iterations below the minimum', () => {
    const e = clone(plain);
    e.kdf.iterations = MIN_ITERATIONS - 1;
    expect(() => checkAdminKeyCopy(e, pair.publicKey)).toThrow(/below the minimum/);
  });

  it('iterations above the maximum, without computing anything', () => {
    const e = clone(plain);
    e.kdf.iterations = MAX_ITERATIONS + 1;
    expect(() => checkAdminKeyCopy(e, pair.publicKey)).toThrow(/above the maximum/);
  });

  it('a salt of the wrong size', () => {
    const e = clone(plain);
    e.kdf.salt = Buffer.alloc(8).toString('base64url');
    expect(() => checkAdminKeyCopy(e, pair.publicKey)).toThrow(/kdf salt/);
  });

  it('an iv of the wrong size', () => {
    const e = clone(plain);
    e.cipher.iv = Buffer.alloc(16).toString('base64url');
    expect(() => checkAdminKeyCopy(e, pair.publicKey)).toThrow(/cipher iv/);
  });

  it('version 1 carrying a hint', () => {
    const e = clone(plain);
    e.hint = 'sneaky';
    expect(() => checkAdminKeyCopy(e, pair.publicKey)).toThrow(/version 1 file cannot carry a hint/);
  });

  it('version 2 without a hint', () => {
    const e = clone(withHint);
    delete e.hint;
    expect(() => checkAdminKeyCopy(e, pair.publicKey)).toThrow(/version 2 without a hint/);
  });

  it('a hint with a control character (it reaches a terminal)', () => {
    const e = clone(withHint);
    e.hint = 'ok\u001b[2Jbad';
    expect(() => checkAdminKeyCopy(e, pair.publicKey)).toThrow(/hint is malformed/);
  });

  it('a hint over 80 characters', () => {
    const e = clone(withHint);
    e.hint = 'a'.repeat(81);
    expect(() => checkAdminKeyCopy(e, pair.publicKey)).toThrow(/hint is malformed/);
  });

  it('an oversize file, before anything else is read', () => {
    const e = clone(plain);
    e.ciphertext = 'A'.repeat(ADMIN_KEY_COPY_MAX_BYTES);
    expect(() => checkAdminKeyCopy(e, pair.publicKey)).toThrow(new RegExp(`larger than ${ADMIN_KEY_COPY_MAX_BYTES} bytes`));
  });

  it('an extra field at any level (an incompatible or hostile file)', () => {
    const top = clone(plain);
    top.extra = 1;
    expect(() => checkAdminKeyCopy(top, pair.publicKey)).toThrow(/unknown field "extra"/);
    const kdf = clone(plain);
    kdf.kdf.extra = 1;
    expect(() => checkAdminKeyCopy(kdf, pair.publicKey)).toThrow(/unknown field "kdf.extra"/);
    const cipher = clone(plain);
    cipher.cipher.extra = 1;
    expect(() => checkAdminKeyCopy(cipher, pair.publicKey)).toThrow(/unknown field "cipher.extra"/);
  });

  it('an unknown kdf or cipher', () => {
    const k = clone(plain);
    k.kdf.name = 'argon2id';
    expect(() => checkAdminKeyCopy(k, pair.publicKey)).toThrow(/unknown kdf or cipher/);
    const c = clone(plain);
    c.cipher.name = 'chacha20';
    expect(() => checkAdminKeyCopy(c, pair.publicKey)).toThrow(/unknown kdf or cipher/);
  });

  it('a ciphertext that is missing, not base64url, or too short to hold the tag', () => {
    const missing = clone(plain);
    delete missing.ciphertext;
    expect(() => checkAdminKeyCopy(missing, pair.publicKey)).toThrow(/ciphertext/);
    const notB64 = clone(plain);
    notB64.ciphertext = 'not base64!';
    expect(() => checkAdminKeyCopy(notB64, pair.publicKey)).toThrow(/ciphertext/);
    const short = clone(plain);
    short.ciphertext = Buffer.alloc(10).toString('base64url');
    expect(() => checkAdminKeyCopy(short, pair.publicKey)).toThrow(/ciphertext/);
  });

  it('a public key that is not a string', () => {
    const e = clone(plain);
    e.publicKey = 5;
    expect(() => checkAdminKeyCopy(e, pair.publicKey)).toThrow(/publicKey/);
  });

  it('never echoes the ciphertext, salt or iv in an error (hard rule 8)', () => {
    const e = clone(plain);
    e.kdf.iterations = 1;
    let message = '';
    try {
      checkAdminKeyCopy(e, pair.publicKey);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).not.toBe('');
    for (const secret of [e.ciphertext, e.kdf.salt, e.cipher.iv]) expect(message).not.toContain(secret);
  });
});

describe('parseAdminKeyCopyText: the text of a key file', () => {
  it('parses a file as admin init writes it', () => {
    expect(parseAdminKeyCopyText(`${JSON.stringify(plain, null, 2)}\n`, pair.publicKey)).toEqual(plain);
  });

  it('refuses text that is not JSON, naming the fix', () => {
    expect(() => parseAdminKeyCopyText('{ nope', pair.publicKey)).toThrow(/not valid JSON/);
  });

  it('refuses an oversize text before parsing it', () => {
    expect(() => parseAdminKeyCopyText(' '.repeat(ADMIN_KEY_COPY_MAX_BYTES + 1), pair.publicKey)).toThrow(/larger than/);
  });
});
