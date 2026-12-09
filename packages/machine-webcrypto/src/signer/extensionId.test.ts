import { describe, expect, it } from 'vitest';
import { EXTENSION_ID, EXTENSION_PUBLIC_KEY, extensionIdFromPublicKey } from './extensionId.js';

describe('extensionIdFromPublicKey', () => {
  it('is Chrome rule: sha256 of the DER public key, first 16 bytes, hex digits 0-f written a-p (32 letters)', async () => {
    // A throwaway key generated here: the expected id is recomputed by hand from the digest, not from the function under test.
    const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign']);
    const der = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey));
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', der));
    const hex = Array.from(digest.slice(0, 16), b => b.toString(16).padStart(2, '0')).join('');
    const expected = Array.from(hex, c => String.fromCharCode('a'.charCodeAt(0) + parseInt(c, 16))).join('');
    const base64 = btoa(String.fromCharCode(...der));
    const id = await extensionIdFromPublicKey(base64);
    expect(id).toBe(expected);
    expect(id).toMatch(/^[a-p]{32}$/);
  });

  it('refuses text that is not base64, with the fix', async () => {
    await expect(extensionIdFromPublicKey('-----BEGIN PUBLIC KEY-----')).rejects.toThrow(/base64/);
    await expect(extensionIdFromPublicKey('')).rejects.toThrow(/base64/);
  });
});

describe('the committed extension key', () => {
  it('pins manifest key -> id: the committed id is the one derived from the committed public key', async () => {
    expect(EXTENSION_PUBLIC_KEY).toMatch(/^[A-Za-z0-9+/]{300,}={0,2}$/);
    expect(await extensionIdFromPublicKey(EXTENSION_PUBLIC_KEY)).toBe(EXTENSION_ID);
  });

  it('is a 2048-bit RSA public key WebCrypto accepts', async () => {
    const der = Uint8Array.from(atob(EXTENSION_PUBLIC_KEY), c => c.charCodeAt(0));
    const key = await crypto.subtle.importKey('spki', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, true, ['verify']);
    expect((key.algorithm as RsaHashedKeyAlgorithm).modulusLength).toBe(2048);
  });
});
