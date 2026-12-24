import { afterEach, describe, expect, it } from 'vitest';
import { DOMAINS_BEFORE_THE_LIST, POLICY_READ_DOMAIN, POLICY_DOMAIN } from '@wadeck-app/machine-webcrypto';
import { SignerError, createExtensionBodySigner, splitTechnical } from './bodySigner.js';
import { createFakeExtensionPort } from './fakePort.js';
import { signerRoute } from './signerRoute.js';

// An extension older than the page answers `unknown-domain`: the person reads "your extension is out of date" and the fix; the raw refusal stays apart, under "Show more".

afterEach(() => signerRoute.reset());

const identity = { adminKeyId: 'a'.repeat(32), adminPublicKey: 'k' };

describe('unknown-domain answered by an old extension', () => {
  it('is said in plain words with the fix, the raw text apart, and the page remembers the domain', async () => {
    const fake = await createFakeExtensionPort({ behavior: { domains: [...DOMAINS_BEFORE_THE_LIST], signs: [...DOMAINS_BEFORE_THE_LIST] } });
    signerRoute.reset();
    signerRoute.setPort(fake);
    const signer = createExtensionBodySigner(fake, { ...identity, adminKeyId: fake.keyId, adminPublicKey: fake.publicKey });
    const error = await signer.signBody(POLICY_READ_DOMAIN, {}).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(SignerError);
    const { code, message } = error as SignerError;
    expect(code).toBe('outdated-extension');
    const { plain, technical } = splitTechnical(message);
    expect(plain).toMatch(/Your signer extension is out of date/);
    expect(plain).toMatch(/reading the policy of a machine/);
    expect(plain).toMatch(/Update the extension/);
    expect(plain).toMatch(/Nothing was signed/);
    expect(plain).not.toMatch(/unknown-domain|machine\/policy-read/);
    expect(technical).toMatch(/unknown-domain/);
    expect(technical).toMatch(/machine\/policy-read\/v1/);
    expect(signerRoute.snapshot().refusedDomains).toEqual([POLICY_READ_DOMAIN]);
  });

  it('a domain the old build knows is still signed (nothing else changes)', async () => {
    const fake = await createFakeExtensionPort({ behavior: { domains: [...DOMAINS_BEFORE_THE_LIST], signs: [...DOMAINS_BEFORE_THE_LIST] } });
    const refused = await fake.send({ v: 1, type: 'sign', domain: POLICY_DOMAIN, body: {}, adminKeyId: fake.keyId }).catch((e: unknown) => e);
    expect(refused).not.toMatchObject({ code: 'unknown-domain' });
  });
});

describe('splitTechnical', () => {
  it('a message with no technical part is all plain', () => {
    expect(splitTechnical('Nothing was signed.')).toEqual({ plain: 'Nothing was signed.', technical: undefined });
  });
});
