// One-off: generates the RSA key pair whose PUBLIC half fixes the id of the extension (manifest `key`) and writes ONLY the public half and the derived id into
// machine-webcrypto/src/signer/extensionKey.ts (a TS file: the page bundle needs the id as a constant).
// The private half is never written and never printed: an unpacked extension needs no private key (only packing a .crx for a store does), so it is discarded
// when this process exits. Refuses to overwrite: a new key is a NEW extension id (every paired browser would lose its pairing).
//
//   node scripts/generate-extension-key.mjs
import { createHash, generateKeyPairSync } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const target = join(here, '..', '..', 'machine-webcrypto', 'src', 'signer', 'extensionKey.ts');
if (existsSync(target)) {
  throw new Error(`${target} already exists: refusing to replace the extension key (a new key is a new extension id and breaks every pairing). Delete the file yourself if that is what you want.`);
}
const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const der = publicKey.export({ type: 'spki', format: 'der' });
const base64 = der.toString('base64');
const hex = createHash('sha256').update(der).digest('hex').slice(0, 32);
const id = Array.from(hex, c => String.fromCharCode(97 + parseInt(c, 16))).join('');
const text = `// GENERATED ONCE by machine-signer-extension/scripts/generate-extension-key.mjs; do not edit. The PUBLIC key only (the private half was discarded: an unpacked
// extension does not need it). Changing it changes the extension id and breaks every pairing. \`extensionId.test.ts\` pins key -> id.

/** Base64 DER (SPKI) public key: the \`key\` field of the extension manifest. */
export const EXTENSION_PUBLIC_KEY = '${base64}';

/** The id Chrome derives from the key above (sha256, first 16 bytes, hex 0-f written a-p). */
export const EXTENSION_ID = '${id}';
`;
writeFileSync(target, text);
console.log(`public key and id written to ${target}`);
