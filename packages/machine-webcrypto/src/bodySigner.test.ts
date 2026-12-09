import { describe, expect, it } from 'vitest';
import { newPair, webKeyFrom } from '../test-support/kit.js';
import { signBody, verifyBody, type BodySigner } from './signed.js';
import { signNoticeRecipients } from './noticeRecipients.js';
import { NOTICE_RECIPIENTS_DOMAIN } from './noticeRecipients.js';

// A BodySigner is "something that signs a body for a domain" without handing out a CryptoKey (the signer extension). Every builder that took the private key
// takes it too, and the domain it asks for is the one of the document.

describe('signBody with a BodySigner', () => {
  it('delegates the domain and the body to the signer and returns what it signed', async () => {
    const pair = newPair();
    const key = await webKeyFrom(pair);
    const asked: Array<{ domain: string; body: unknown }> = [];
    const signer: BodySigner = {
      kind: 'body-signer',
      async signBody(domain, body) {
        asked.push({ domain, body });
        return signBody(domain, body, key);
      },
    };
    const body = { v: 1, n: 3 };
    const signed = await signBody('machine/test/v1', body, signer);
    expect(asked).toEqual([{ domain: 'machine/test/v1', body }]);
    expect(await verifyBody('machine/test/v1', signed, pair.publicKey)).toBe(true);
  });

  it('a builder signs through it with its own domain', async () => {
    const pair = newPair();
    const key = await webKeyFrom(pair);
    const domains: string[] = [];
    const signer: BodySigner = { kind: 'body-signer', async signBody(domain, body) { domains.push(domain); return signBody(domain, body, key); } };
    const signed = await signNoticeRecipients({ v: 1, adminKeyId: 'a'.repeat(32), serial: 5, issuedAt: 5, recipients: [] }, signer);
    expect(domains).toEqual([NOTICE_RECIPIENTS_DOMAIN]);
    expect(await verifyBody(NOTICE_RECIPIENTS_DOMAIN, signed as never, pair.publicKey)).toBe(true);
  });
});
