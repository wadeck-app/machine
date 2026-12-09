// The id of the signer extension, derived from its manifest `key` the way Chrome does (sha256 of the DER public key, first 16 bytes, each hex digit 0-f written
// a-p). The page needs the id as a constant (chrome.runtime.sendMessage names it); the key is committed in `extensionKey.ts` and the test pins key -> id.
// The id is public: it names the extension, it authenticates nothing.

export { EXTENSION_ID, EXTENSION_PUBLIC_KEY } from './extensionKey.js';

export async function extensionIdFromPublicKey(publicKeyBase64: string): Promise<string> {
  if (typeof publicKeyBase64 !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(publicKeyBase64)) {
    throw new Error('the extension public key must be one line of base64 text (the DER public key, no PEM header): copy it from extensionKey.ts');
  }
  const der = Uint8Array.from(atob(publicKeyBase64), c => c.charCodeAt(0));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', der));
  return Array.from(digest.slice(0, 16), b => String.fromCharCode(97 + (b >> 4)) + String.fromCharCode(97 + (b & 15))).join('');
}
