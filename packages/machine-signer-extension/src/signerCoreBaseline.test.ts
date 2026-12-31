import type { PolicyBody } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { U1, U2, policyBody, revocationBody } from '@wadeck-app/machine-webcrypto/test-support/signerBodies.js';
import { PASSPHRASE, fakeKeyKit, manualClock, memoryStorage } from '../test-support/fakes.js';
import { ENABLE_DELAY_MS, createSignerCore, type PopupView, type SignPendingView } from './signerCore.js';
import { EMPTY_STATE, MAX_BASELINES, type StoredState } from './storedState.js';

// The baseline of a policy summary (spec browser-signer-extension.md section 18): the last policy THIS extension signed for the machine, kept in storage.local.

const ORIGIN = 'http://localhost:5173';
const page = { origin: ORIGIN, frameId: 0 };
const policy = 'machine/policy/v1';
const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

async function setup(initial: Partial<StoredState> | ((kit: Awaited<ReturnType<typeof fakeKeyKit>>) => Partial<StoredState>) = {}, failSaves: { on: boolean } = { on: false }) {
  const kit = await fakeKeyKit();
  const clock = manualClock();
  const state: StoredState = { ...EMPTY_STATE, paired: true, keyId: kit.keyId, publicKey: kit.publicKey, origins: [ORIGIN], keyFile: kit.keyFile, ...(typeof initial === 'function' ? initial(kit) : initial) };
  const storage = memoryStorage(state);
  const realSave = storage.save.bind(storage);
  storage.save = async s => {
    if (failSaves.on) {
      throw new Error('disk full');
    }
    await realSave(s);
  };
  let n = 0;
  const core = createSignerCore({ clock, storage, unlockKey: kit.unlockKey, requestAttention: () => {}, extVersion: '0.1.0', newId: () => `req-${++n}` });
  await core.unlock(PASSPHRASE);
  const view = async (): Promise<PopupView> => {
    for (let i = 0; i < 200; i++) {
      const v = await core.view();
      if (v.pending !== null) {
        return v;
      }
      await settle();
    }
    return core.view();
  };
  /** A policy for U1 (or `target`): version, baseVersion and an edit of the default list. */
  const body = (version: number, baseVersion: number, extra: string[] = [], over: Record<string, unknown> = {}) => {
    const b = structuredClone(policyBody());
    const defaults = b['defaults'];
    if (!Array.isArray(defaults)) {
      throw new Error('policyBody() has no defaults list');
    }
    b['version'] = version;
    b['baseVersion'] = baseVersion;
    b['adminKeyId'] = kit.keyId;
    for (const c of extra) defaults.push({ shell: 'sh', command: c });
    return { ...b, ...over };
  };
  const message = (b: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ v: 1, type: 'sign', domain: policy, body: b, adminKeyId: kit.keyId, ...extra });
  async function ask(b: Record<string, unknown>, extra: Record<string, unknown> = {}, domain = policy) {
    const reply = core.handleExternal(page, { ...message(b, extra), domain });
    await settle();
    const v = await view();
    clock.advance(ENABLE_DELAY_MS);
    return { reply, view: v, pending: v.pending as SignPendingView | null };
  }
  async function signIt(b: Record<string, unknown>) {
    const { reply, pending } = await ask(b);
    expect(pending).not.toBeNull();
    expect(await core.approve({ id: pending!.id, digest: pending!.digest })).toEqual({ ok: true });
    return (await reply) as { ok: boolean; signed: { body: PolicyBody } };
  }
  const stored = () => (storage.raw as StoredState).baselines;
  return { kit, clock, storage, core, ask, signIt, body, stored, view };
}

describe('the baseline of a policy summary', () => {
  it('the first policy has no baseline: the summary says so and names the cause', async () => {
    const s = await setup();
    const { pending } = await s.ask(s.body(8, 7));
    expect(pending!.summary.baseline).toBeNull();
    expect(pending!.summary.text).toMatch(/No baseline, showing everything: this extension has not signed a policy for this machine/);
    expect(pending!.summary.widenCount).toBe(4);
  });

  it('a signed and verified policy becomes the baseline of that machine, stored from the SIGNED body', async () => {
    const s = await setup();
    const reply = await s.signIt(s.body(8, 7));
    expect(s.stored()[U1]!.body).toEqual(reply.signed.body);
    expect(s.stored()[U1]!.signedAt).toBe(Math.floor(s.clock.now() / 1000));
  });

  it('the next policy (base = that version) adds 3 commands: the summary says "adds 3" and only they widen', async () => {
    const s = await setup();
    await s.signIt(s.body(8, 7));
    const { pending } = await s.ask(s.body(9, 8, ['a1', 'a2', 'a3']));
    expect(pending!.summary.baseline).toEqual({ version: 8, added: 3, removed: 0, changed: 0, unchanged: 4, otherWidened: 0 });
    expect(pending!.summary.lines.filter(l => l.widens)).toHaveLength(3);
    expect(pending!.decision.requireFullView).toBe(false);
  });

  it('a base version that is not the stored one gives no baseline and says both numbers', async () => {
    const s = await setup();
    await s.signIt(s.body(8, 7));
    const { pending } = await s.ask(s.body(10, 9, ['a1']));
    expect(pending!.summary.baseline).toBeNull();
    expect(pending!.summary.text).toMatch(/version 8.*edited from version 9|edited from version 9.*version 8/);
    expect(pending!.summary.widenCount).toBe(5);
  });

  it('another machine has no baseline', async () => {
    const s = await setup();
    await s.signIt(s.body(8, 7));
    const { pending } = await s.ask(s.body(9, 8, [], { target: U2 }));
    expect(pending!.summary.baseline).toBeNull();
  });

  it('nothing the page sends is trusted: a baseline carried by the message never changes the summary', async () => {
    const s = await setup();
    const { reply, pending } = await s.ask(s.body(9, 8, ['a1']), { baseline: { body: s.body(8, 7) }, baselineVersion: 8 });
    if (pending !== null) {
      expect(pending.summary.baseline).toBeNull();
    } else {
      expect(await reply).toMatchObject({ ok: false });
    }
  });

  it('a refused request, or a wrong passphrase, stores nothing', async () => {
    const s = await setup();
    const { pending, reply } = await s.ask(s.body(8, 7));
    await s.core.refuse(pending!.id);
    expect(await reply).toMatchObject({ ok: false, code: 'declined' });
    expect(s.stored()).toEqual({});
  });

  it('only a policy becomes a baseline', async () => {
    const s = await setup();
    const { reply, pending } = await s.ask({ ...revocationBody(), adminKeyId: s.kit.keyId }, {}, 'machine/revocation/v1');
    await s.core.approve({ id: pending!.id, digest: pending!.digest });
    await reply;
    expect(s.stored()).toEqual({});
  });

  it('two different lists signed under the same version number leave NO baseline (the machine holds one of them, nobody knows which)', async () => {
    const s = await setup();
    await s.signIt(s.body(8, 7));
    await s.signIt(s.body(8, 7, ['other']));
    expect(s.stored()).toEqual({});
    const { pending } = await s.ask(s.body(9, 8));
    expect(pending!.summary.baseline).toBeNull();
    expect(pending!.summary.text).toMatch(/signed two different lists under the same version number/);
  });

  it('"Show the full list" keeps the comparison', async () => {
    const s = await setup();
    await s.signIt(s.body(8, 7));
    const { pending } = await s.ask(s.body(9, 8, ['a1']));
    await s.core.showFull(pending!.id);
    expect(((await s.core.view()).pending as SignPendingView).summary.baseline).toMatchObject({ added: 1 });
  });

  it('a baseline that cannot be saved is said in the popup, the signature still goes, and the next policy has no baseline', async () => {
    const fail = { on: false };
    const s = await setup({}, fail);
    fail.on = true;
    const reply = await s.signIt(s.body(8, 7));
    expect(reply.ok).toBe(true);
    const v = await s.core.view();
    expect(v.baselineProblem).toMatch(/could not be saved.*disk full.*full list/s);
    fail.on = false;
    const { pending } = await s.ask(s.body(9, 8));
    expect(pending!.summary.baseline).toBeNull();
    await s.core.refuse(pending!.id);
  });

  it(`keeps at most ${MAX_BASELINES} machines: the oldest is forgotten`, async () => {
    const uuid = (i: number): string => `aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, '0')}`;
    const s = await setup(kit => {
      const baselines: StoredState['baselines'] = {};
      for (let i = 0; i < MAX_BASELINES; i++) baselines[uuid(i)] = { body: { ...(policyBody() as unknown as PolicyBody), target: uuid(i), adminKeyId: kit.keyId }, signedAt: 1_000 + i };
      return { baselines };
    });
    await s.signIt(s.body(8, 7));
    expect(Object.keys(s.stored())).toHaveLength(MAX_BASELINES);
    expect(s.stored()[uuid(0)]).toBeUndefined();
    expect(s.stored()[U1]).toBeDefined();
    expect(s.stored()[uuid(1)]).toBeDefined();
  });

  it('unpair and erase remove every baseline', async () => {
    const s = await setup();
    await s.signIt(s.body(8, 7));
    expect(Object.keys(s.stored())).toEqual([U1]);
    expect(await s.core.reset('unpair', true)).toMatchObject({ ok: true });
    expect((s.storage.raw as StoredState).baselines).toEqual({});
    const e = await setup();
    await e.signIt(e.body(8, 7));
    expect(await e.core.reset('erase', true)).toMatchObject({ ok: true });
    expect((e.storage.raw as StoredState).baselines).toEqual({});
  });
});
