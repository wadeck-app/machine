import { signBody, type Json } from '@wadeck-app/machine-webcrypto';
import { describe, expect, it } from 'vitest';
import { newPair, webKeyFrom } from '@wadeck-app/machine-webcrypto/test-support/kit.js';
import { U1, U2, policyBody } from '@wadeck-app/machine-webcrypto/test-support/signerBodies.js';
import { PASSPHRASE, fakeKeyKit, manualClock, memoryStorage } from '../test-support/fakes.js';
import { createSignerCore, type SignManyPendingView } from './signerCore.js';
import { EMPTY_STATE, type StoredState } from './storedState.js';

// MACH-338: the page may send the signed policy the next one is edited from. The extension compares with it ONLY after it verified the signature with its pinned key.

const ORIGIN = 'http://localhost:5173';
const page = { origin: ORIGIN, frameId: 0 };
const POLICY = 'machine/policy/v1';
const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

async function setup(stored: (kit: Awaited<ReturnType<typeof fakeKeyKit>>) => StoredState['baselines'] = () => ({})) {
  const kit = await fakeKeyKit();
  const clock = manualClock();
  const state: StoredState = { ...EMPTY_STATE, paired: true, keyId: kit.keyId, publicKey: kit.publicKey, origins: [ORIGIN], keyFile: kit.keyFile, keep: '5', baselines: stored(kit) };
  const core = createSignerCore({ clock, storage: memoryStorage(state), unlockKey: kit.unlockKey, requestAttention: () => {}, extVersion: '0.1.0', newId: () => 'req-1' });
  await core.unlock(PASSPHRASE);
  const policyOf = (version: number, base: number, commands: Array<Record<string, unknown>>, over: Record<string, unknown> = {}) => {
    const { deny: _deny, ...rest } = policyBody();
    return { ...rest, v: 1, target: U1, version, baseVersion: base, adminKeyId: kit.keyId, defaults: commands, peers: {}, ...over };
  };
  const commands = (task: Record<string, unknown> = {}) => [{ shell: 'bash', command: 'ver' }, { shell: 'bash', command: 'task new', ...task }];
  const before = policyOf(8, 7, commands({ limits: { maxCalls: 1 } }));
  const next = policyOf(9, 8, commands());
  const signed = async (body: Record<string, unknown>, pair = kit.pair) => (await signBody(POLICY, body as Json, await webKeyFrom(pair))) as unknown as { body: Record<string, unknown>; signature: string };
  /** Sends the next policy with `previous` and returns what the popup shows. */
  async function show(previous: unknown, body: Record<string, unknown> = next): Promise<SignManyPendingView> {
    void core.handleExternal(page, { v: 2, type: 'sign-many', adminKeyId: kit.keyId, items: [{ kind: 'sign', domain: POLICY, body, ...(previous === undefined ? {} : { previous }) }] });
    for (let i = 0; i < 200; i++) {
      const v = await core.view();
      if (v.pending !== null) {
        return v.pending as SignManyPendingView;
      }
      await settle();
    }
    throw new Error('no request on screen');
  }
  return { kit, core, before, next, signed, show, policyOf, commands };
}

const CHANGE = { text: 'Changed, 1 call -> permanent: bash "task new"', widens: true };

describe('the previous policy sent by the page', () => {
  it('status says this build takes it', async () => {
    const s = await setup();
    expect(await s.core.handleExternal(page, { v: 1, type: 'status' })).toMatchObject({ previousPolicy: true });
  });

  it('signed by the pinned key, for this machine, at the base version: only what changes is listed', async () => {
    const s = await setup();
    const view = await s.show(await s.signed(s.before));
    expect(view.commands).toEqual([CHANGE]);
    expect(view.unchanged).toBe(1);
    expect(view.noComparison).toBeNull();
  });

  it.each<[string, RegExp, (s: Awaited<ReturnType<typeof setup>>) => Promise<unknown>]>([
    ['signed by another key', /does not verify with the admin key/, s => s.signed(s.before, newPair())],
    ['altered after signing', /does not verify with the admin key/, async s => ({ ...(await s.signed(s.before)), body: s.next })],
    ['for another machine', /another machine/, s => s.signed({ ...s.before, target: U2 })],
    ['not the base version', /version 6 .* version 8/, s => s.signed({ ...s.before, version: 6, baseVersion: 5 })],
  ])('%s: not used, and the popup says why in one line', async (_name, why, previous) => {
    const s = await setup();
    const view = await s.show(await previous(s));
    expect(view.noComparison).toMatch(why);
    expect(view.headline).toBe('Allow 2 commands on machine 11111111');
  });

  it('another list than the one signed here under the same version: neither is used', async () => {
    const { deny: _deny, ...rest } = policyBody();
    const s = await setup(kit => ({ [U1]: { body: { ...rest, v: 1, target: U1, version: 8, baseVersion: 7, adminKeyId: kit.keyId, defaults: [], peers: {} } as never, signedAt: 1 } }));
    const view = await s.show(await s.signed(s.before));
    expect(view.noComparison).toMatch(/two different lists under version 8/);
  });

  it('nothing sent: the list signed here is still used', async () => {
    const s = await setup();
    const view = await s.show(undefined);
    expect(view.noComparison).toMatch(/has not signed a policy for this machine/);
  });
});
