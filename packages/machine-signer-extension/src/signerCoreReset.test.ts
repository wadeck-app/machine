import { describe, expect, it } from 'vitest';
import { fakeKeyKit, manualClock, memoryStorage, PASSPHRASE } from '../test-support/fakes.js';
import { ENABLE_DELAY_MS, createSignerCore, type PopupView } from './signerCore.js';
import { EMPTY_STATE, StoredStateError, type StoredState } from './storedState.js';

// Persistence of the user's durations across a restart of the extension (the worker and the offscreen document can be stopped at any time), a loud answer on damaged data,
// and the reset flow (spec browser-signer-extension.md 15 question 16, section 17.4).

const ORIGIN = 'http://localhost:5173';
const page = { origin: ORIGIN, frameId: 0 };
const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

async function boot(initial?: unknown, kitIn?: Awaited<ReturnType<typeof fakeKeyKit>>) {
  const kit = kitIn ?? (await fakeKeyKit());
  const clock = manualClock();
  const storage = memoryStorage();
  if (initial !== undefined) {
    storage.raw = structuredClone(initial);
  }
  let n = 0;
  const make = () => createSignerCore({ clock, storage, unlockKey: kit.unlockKey, requestAttention: () => {}, extVersion: '0.1.0', newId: () => `req-${++n}` });
  return { kit, clock, storage, make, core: make() };
}
const pairedState = (kit: Awaited<ReturnType<typeof fakeKeyKit>>, over: Partial<StoredState> = {}): StoredState => ({ ...EMPTY_STATE, paired: true, keyId: kit.keyId, publicKey: kit.publicKey, origins: [ORIGIN], keyFile: kit.keyFile, ...over });

describe('the durations of the user survive a restart', () => {
  it('a duration added and chosen in the popup is read back by a new core on the same storage', async () => {
    const kit = await fakeKeyKit();
    const s = await boot(pairedState(kit), kit);
    expect(await s.core.addCustomMinutes('45')).toEqual({ ok: true });
    expect(await s.core.setKeep('45')).toEqual({ ok: true });
    const restarted = s.make();
    const view = await restarted.view();
    expect(view.customMinutes).toEqual([45]);
    expect(view.keep).toBe('45');
    expect(view.options.some(o => o.value === '45' && o.custom)).toBe(true);
    // The saved value is exactly the validated state.
    expect(s.storage.raw).toMatchObject({ customMinutes: [45], keep: '45' });
  });

  it('a removed duration is gone after a restart, and the default replaces the one in use', async () => {
    const kit = await fakeKeyKit();
    const s = await boot(pairedState(kit, { customMinutes: [45], keep: '45' }), kit);
    expect(await s.core.removeCustomMinutes(45)).toMatchObject({ ok: true, message: expect.stringContaining('back to') });
    const view = await s.make().view();
    expect(view.customMinutes).toEqual([]);
    // The extension default (EXTENSION_DEFAULT_KEEP, MACH-199) replaces the removed duration.
    expect(view.keep).toBe('60');
  });
});

describe('damaged stored data is loud, with the fix, for the page and for the popup', () => {
  const damaged = (kit: Awaited<ReturnType<typeof fakeKeyKit>>) => ({ ...pairedState(kit), customMinutes: [1000] });

  it('a page gets the code damaged-state, the field and what to do; nothing is signed, nothing is repaired silently', async () => {
    const kit = await fakeKeyKit();
    const s = await boot(damaged(kit), kit);
    const reply = (await s.core.handleExternal(page, { v: 1, type: 'status' })) as { ok: boolean; code: string; message: string };
    expect(reply).toMatchObject({ ok: false, code: 'damaged-state' });
    expect(reply.message).toMatch(/customMinutes/);
    expect(reply.message).toMatch(/Erase the extension's data/);
    expect(s.storage.saves).toEqual([]);
  });

  it('the popup view throws the StoredStateError (the glue turns it into a screen with the erase button)', async () => {
    const kit = await fakeKeyKit();
    const s = await boot(damaged(kit), kit);
    await expect(s.core.view()).rejects.toThrow(StoredStateError);
  });

  it('erase replaces the damaged data by the empty state (and says that the durations go too), after an explicit confirmation', async () => {
    const kit = await fakeKeyKit();
    const s = await boot(damaged(kit), kit);
    expect(await s.core.reset('erase', false)).toMatchObject({ ok: false, code: 'confirm-needed' });
    expect(s.storage.saves).toEqual([]);
    const done = await s.core.reset('erase', true);
    expect(done).toMatchObject({ ok: true, message: expect.stringContaining('durations') });
    expect(s.storage.raw).toEqual(EMPTY_STATE);
    expect((await s.core.view()).paired).toBe(false);
    expect(await s.core.handleExternal(page, { v: 1, type: 'status' })).toMatchObject({ paired: false });
  });
});

describe('unpair', () => {
  it('needs the confirmation, then erases the key file copy, the pairing and the origins, locks the key, and KEEPS the durations (preferences, not secrets)', async () => {
    const kit = await fakeKeyKit();
    const s = await boot(pairedState(kit, { customMinutes: [45], keep: '45', signOnlyWithExtension: true }), kit);
    expect(await s.core.unlock(PASSPHRASE)).toEqual({ ok: true });
    expect((await s.core.view()).unlocked).toBe(true);
    expect(await s.core.reset('unpair', false)).toMatchObject({ ok: false, code: 'confirm-needed' });
    expect((await s.core.view()).paired).toBe(true);
    const done = await s.core.reset('unpair', true);
    expect(done).toMatchObject({ ok: true });
    expect(s.storage.raw).toEqual({ ...EMPTY_STATE, customMinutes: [45], keep: '45' });
    const view = await s.core.view();
    expect(view).toMatchObject({ paired: false, unlocked: false, keyId: null, hint: null, signOnlyWithExtension: false, customMinutes: [45], keep: '45' });
    // The page that was paired is told so, and cannot sign.
    expect(await s.core.handleExternal(page, { v: 1, type: 'status' })).toMatchObject({ paired: false, unlocked: false, keyId: null });
    expect(await s.core.handleExternal(page, { v: 1, type: 'lock' })).toMatchObject({ ok: false, code: 'not-paired' });
  });

  it('a request on screen is declined, not left hanging', async () => {
    const kit = await fakeKeyKit();
    const s = await boot(pairedState(kit, { keep: '5' }), kit);
    const reply = s.core.handleExternal(page, { v: 1, type: 'setKeepUnlocked', keep: '60' });
    await settle();
    for (let i = 0; i < 100 && (await s.core.view()).pending === null; i++) await settle();
    s.clock.advance(ENABLE_DELAY_MS);
    expect(await s.core.reset('unpair', true)).toMatchObject({ ok: true });
    expect(await reply).toMatchObject({ ok: false, code: 'declined' });
    expect(((await s.core.view()) as PopupView).pending).toBeNull();
  });

  it('says so when there is nothing to unpair', async () => {
    const s = await boot();
    expect(await s.core.reset('unpair', true)).toMatchObject({ ok: false, code: 'not-paired' });
  });

  it('an unknown scope is refused by name', async () => {
    const s = await boot();
    expect(await s.core.reset('everything' as never, true)).toMatchObject({ ok: false, code: 'bad-request' });
  });

  it('a new pairing works after an unpair (the key file is imported again)', async () => {
    const kit = await fakeKeyKit();
    const s = await boot(pairedState(kit), kit);
    await s.core.reset('unpair', true);
    const reply = s.core.handleExternal(page, { v: 1, type: 'pair', adminKeyId: kit.keyId, adminPublicKey: kit.publicKey });
    await settle();
    let view = await s.core.view();
    for (let i = 0; i < 100 && view.pending === null; i++) {
      await settle();
      view = await s.core.view();
    }
    expect(view.pending).toMatchObject({ kind: 'pair', needsKeyFile: true });
    s.clock.advance(ENABLE_DELAY_MS);
    expect(await s.core.approvePair({ id: view.pending!.id, keyFile: kit.keyFile, passphrase: PASSPHRASE, typedKeyId: kit.keyId, enableSignOnly: false })).toEqual({ ok: true });
    expect(await reply).toEqual({ v: 1, ok: true });
  });
});
