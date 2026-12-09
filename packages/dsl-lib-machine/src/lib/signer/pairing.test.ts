import { beforeEach, describe, expect, it } from 'vitest';
import { createFakeExtensionPort, type FakeExtension } from './fakePort.js';
import { pairExtension } from './pairing.js';
import { SignerError } from './bodySigner.js';

let fake: FakeExtension;
beforeEach(async () => {
  fake = await createFakeExtensionPort({ behavior: { paired: false } });
});
const identity = () => ({ adminKeyId: fake.keyId, adminPublicKey: fake.publicKey });

describe('pairExtension', () => {
  it('sends ONE pair message with the key id and the public key, nothing else, and the extension is paired afterwards', async () => {
    await pairExtension(fake, identity());
    expect(fake.received).toHaveLength(1);
    expect(fake.received[0]).toEqual({ v: 1, type: 'pair', adminKeyId: fake.keyId, adminPublicKey: fake.publicKey });
    expect(fake.behavior.paired).toBe(true);
  });

  it('the human cancels the pairing window: loud, with the way to retry, nothing paired', async () => {
    fake.behavior.pairWindow = 'cancel';
    await expect(pairExtension(fake, identity())).rejects.toThrow(/Nothing was paired.*Pair the extension/s);
    expect(fake.behavior.paired).toBe(false);
  });

  it('the extension holds another key: says so and what to do', async () => {
    fake.behavior.paired = true;
    await expect(pairExtension(fake, { adminKeyId: '0'.repeat(32), adminPublicKey: fake.publicKey })).rejects.toThrow(/another admin key|holds key/);
  });

  it('an absent extension is a named failure, not a silent one', async () => {
    fake.behavior.installed = false;
    await expect(pairExtension(fake, identity())).rejects.toBeInstanceOf(SignerError);
  });
});
