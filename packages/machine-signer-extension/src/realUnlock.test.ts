import { encryptAdminKey, keyId as coreKeyId } from '@wadeck-app/machine-core';
import { unlockAdminKey, verifyBody } from '@wadeck-app/machine-webcrypto';
import { describe, expect, it } from 'vitest';
import { STRONG, newPair } from '@wadeck-app/machine-webcrypto/test-support/kit.js';
import { revocationBody } from '@wadeck-app/machine-webcrypto/test-support/signerBodies.js';
import { manualClock, memoryStorage } from '../test-support/fakes.js';
import { ENABLE_DELAY_MS, createSignerCore } from './signerCore.js';

// The ONE test that runs the real key derivation (600 000 PBKDF2 iterations, once): the file machine-core writes, opened by the production unlock, pairing,
// then a signature with the click alone while the key is held. Everything else uses an instant fake unlock.
describe('pair and sign with a real admin key file', () => {
  it('works end to end', async () => {
    const pair = newPair();
    const keyFile = JSON.stringify(encryptAdminKey(pair, STRONG));
    const keyId = coreKeyId(pair.publicKey);
    const clock = manualClock();
    const storage = memoryStorage();
    const core = createSignerCore({ clock, storage, unlockKey: (file, passphrase) => unlockAdminKey(file, passphrase, { extractable: false }), requestAttention: () => {}, extVersion: '0.1.0', newId: (() => { let n = 0; return () => `r${++n}`; })() });
    const origin = 'http://localhost:5173';
    const wait = (): Promise<void> => new Promise(r => setTimeout(r, 0));
    const shown = async () => {
      for (let i = 0; i < 200; i++) {
        const v = await core.view();
        if (v.pending !== null) {
          return v;
        }
        await wait();
      }
      throw new Error('nothing shown');
    };

    const paired = core.handleExternal({ origin, frameId: 0 }, { v: 1, type: 'pair', adminKeyId: keyId, adminPublicKey: pair.publicKey });
    const pairView = await shown();
    clock.advance(ENABLE_DELAY_MS);
    expect(await core.approvePair({ id: pairView.pending!.id, keyFile, passphrase: STRONG, typedKeyId: keyId, enableSignOnly: false })).toEqual({ ok: true });
    expect(await paired).toEqual({ v: 1, ok: true });

    const reply = core.handleExternal({ origin, frameId: 0 }, { v: 1, type: 'sign', domain: 'machine/revocation/v1', body: { ...revocationBody(), adminKeyId: keyId }, adminKeyId: keyId });
    const signView = await shown();
    clock.advance(ENABLE_DELAY_MS);
    const p = signView.pending as { id: string; digest: string; needsPassphrase: boolean };
    expect(p.needsPassphrase).toBe(false);
    expect(await core.approve({ id: p.id, digest: p.digest })).toEqual({ ok: true });
    const answer = (await reply) as { ok: true; signed: never };
    expect(await verifyBody('machine/revocation/v1', answer.signed, pair.publicKey)).toBe(true);
  });
});
