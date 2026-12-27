import { afterEach } from 'vitest';
import { createFakeExtensionPort, type FakeExtension } from './fakePort.js';
import { signerRoute } from './signerRoute.js';

// Test helper: the signer extension ON with a fake that holds the SAME admin key as the machine-core fixture of a flow test (its PKCS8 bytes), so the signatures verify
// against the pinned key. The route is reset after each test.

export async function extensionFor(admin: { publicKey: string; privateKeyPkcs8: Uint8Array }): Promise<FakeExtension> {
  const privateKey = await crypto.subtle.importKey('pkcs8', admin.privateKeyPkcs8 as BufferSource, 'Ed25519', false, ['sign']);
  const fake = await createFakeExtensionPort({ key: { privateKey, publicKey: admin.publicKey } });
  signerRoute.reset();
  signerRoute.setPort(fake);
  signerRoute.setEnabled(true);
  return fake;
}

/** Call once in a describe: puts the route back to OFF after every test. */
export function resetExtensionRouteAfterEach(): void {
  afterEach(() => signerRoute.reset());
}

/** What the flows must never send to the extension. */
export function assertNoPassphraseSent(fake: FakeExtension): void {
  for (const m of fake.received) {
    if (/passphrase/i.test(JSON.stringify(m))) {
      throw new Error(`a message to the extension carries a passphrase field: ${JSON.stringify(m).slice(0, 120)}`);
    }
  }
}
