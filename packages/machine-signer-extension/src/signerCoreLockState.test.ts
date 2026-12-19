import { describe, expect, it } from 'vitest';
import { PASSPHRASE, fakeKeyKit, manualClock, memoryStorage } from '../test-support/fakes.js';
import { createSignerCore } from './signerCore.js';
import { EMPTY_STATE } from './storedState.js';

// The toolbar icon follows the lock state: the core says every CHANGE of it (unlock, lock now, expiry, unpair), once each, through `onLockState`.
async function setup() {
  const kit = await fakeKeyKit();
  const clock = manualClock();
  const state = { ...EMPTY_STATE, paired: true, keyId: kit.keyId, publicKey: kit.publicKey, origins: ['http://localhost:5173'], keyFile: kit.keyFile, keep: '5' };
  const seen: boolean[] = [];
  const core = createSignerCore({ clock, storage: memoryStorage(state), unlockKey: kit.unlockKey, requestAttention: () => {}, extVersion: '0.1.0', newId: () => 'id', onLockState: unlocked => seen.push(unlocked) });
  return { clock, core, seen };
}

describe('onLockState', () => {
  it('says unlocked after an unlock, locked after Lock now', async () => {
    const s = await setup();
    await s.core.unlock(PASSPHRASE);
    expect(s.seen).toEqual([true]);
    await s.core.lockNow();
    expect(s.seen).toEqual([true, false]);
  });

  it('says locked when the unlock expires by itself', async () => {
    const s = await setup();
    await s.core.unlock(PASSPHRASE);
    s.clock.advance(300_000);
    expect(s.seen).toEqual([true, false]);
  });

  it('says locked when the extension is unpaired while unlocked', async () => {
    const s = await setup();
    await s.core.unlock(PASSPHRASE);
    await s.core.reset('unpair', true);
    expect(s.seen).toEqual([true, false]);
  });

  it('says nothing when the state does not change (a failed unlock, a lock while locked)', async () => {
    const s = await setup();
    await s.core.unlock('not the passphrase at all, sorry 1');
    await s.core.lockNow();
    expect(s.seen).toEqual([]);
  });
});
