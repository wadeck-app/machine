import type { PolicyBody } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { U1, policyBodyWithAliases } from '../../machine-webcrypto/test-support/signerBodies.js';
import { PASSPHRASE, fakeKeyKit, manualClock, memoryStorage } from '../test-support/fakes.js';
import { ENABLE_DELAY_MS, createSignerCore, type PopupView, type SignPendingView } from './signerCore.js';
import { EMPTY_STATE, type StoredState } from './storedState.js';

// Policy body version 5 (command aliases, decision 183) at the level of the signer core: a body this build cannot show never reaches the popup,
// a valid one is summarized with the aliases visible, and a changed alias against the stored baseline is a widening.

const ORIGIN = 'http://localhost:5173';
const page = { origin: ORIGIN, frameId: 0 };
const policy = 'machine/policy/v1';
const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

async function setup() {
  const kit = await fakeKeyKit();
  const clock = manualClock();
  const state: StoredState = { ...EMPTY_STATE, paired: true, keyId: kit.keyId, publicKey: kit.publicKey, origins: [ORIGIN], keyFile: kit.keyFile };
  const storage = memoryStorage(state);
  let n = 0;
  const core = createSignerCore({ clock, storage, unlockKey: kit.unlockKey, requestAttention: () => {}, extVersion: '0.1.0', newId: () => `req-${++n}` });
  await core.unlock(PASSPHRASE);
  const body = (over: Record<string, unknown> = {}) => ({ ...(structuredClone(policyBodyWithAliases()) as Record<string, unknown>), adminKeyId: kit.keyId, ...over });
  const message = (b: Record<string, unknown>) => ({ v: 1, type: 'sign', domain: policy, body: b, adminKeyId: kit.keyId });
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
  async function ask(b: Record<string, unknown>) {
    const reply = core.handleExternal(page, message(b));
    await settle();
    const v = await view();
    clock.advance(ENABLE_DELAY_MS);
    return { reply, pending: v.pending as SignPendingView | null };
  }
  return { kit, clock, storage, core, body, ask, message };
}

describe('a policy body this extension cannot show never reaches the popup', () => {
  it('a v8 policy (newer than any body this build reads): refused at once with the cause and the fix of the extension; no popup, no digest, nothing signed', async () => {
    const s = await setup();
    const reply = await s.core.handleExternal(page, s.message(s.body({ v: 8 })));
    expect(reply).toMatchObject({ ok: false, code: 'bad-body' });
    const text = (reply as { message: string }).message;
    expect(text).toContain('this extension cannot show a policy of body version 8 (it reads up to 7): update the extension, then sign again');
    expect(text).not.toMatch(/machine cli update/);
    expect((await s.core.view()).pending).toBeNull();
    expect(JSON.stringify(reply)).not.toMatch(/signature|digest/);
  });

  it('a v5 body with an unknown extra field: refused, the field is named, the fix is the extension; no popup', async () => {
    const s = await setup();
    const reply = await s.core.handleExternal(page, s.message(s.body({ somethingNew: { a: 1 } })));
    expect(reply).toMatchObject({ ok: false, code: 'bad-body' });
    const text = (reply as { message: string }).message;
    expect(text).toMatch(/"somethingNew"/);
    expect(text).toMatch(/update the extension, then sign again/);
    expect(text).not.toMatch(/machine cli update/);
    expect((await s.core.view()).pending).toBeNull();
  });

  it('after a refusal the extension is free for the next request (nothing stays pending)', async () => {
    const s = await setup();
    await s.core.handleExternal(page, s.message(s.body({ v: 6 })));
    const { pending } = await s.ask(s.body());
    expect(pending).not.toBeNull();
  });
});

describe('a valid v5 policy is summarized with the aliases visible in the popup data', () => {
  it('shows every definition, the entries as written and their full expansion; the digest is of the canonical body', async () => {
    const s = await setup();
    const { pending } = await s.ask(s.body());
    expect(pending).not.toBeNull();
    const text = pending!.summary.text;
    expect(text).toContain('Policy format version 5');
    expect(text).toContain('<@sbx> = "/usr/bin/sbx"');
    expect(text).toContain('expands to: "/usr/bin/sbx list"');
    expect(text).toContain('expands to: "/usr/bin/sbx rm"');
    expect(pending!.summary.widens).toBe(true);
    expect(pending!.digest).toMatch(/^[0-9a-f]{64}$/);
    // the expansion lines are lines of the summary the popup draws
    expect(pending!.summary.lines.filter(l => l.text.startsWith('expands to:')).length).toBeGreaterThanOrEqual(4);
  });

  it('signing it stores it as the baseline; the next policy with a retargeted alias is a widening against it, with every use', async () => {
    const s = await setup();
    const first = await s.ask(s.body());
    const reply = s.core.approve({ id: first.pending!.id, digest: first.pending!.digest });
    expect(await reply).toEqual({ ok: true });
    expect(((s.storage.raw as StoredState).baselines[U1]!.body as PolicyBody).aliases).toEqual(policyBodyWithAliases().aliases);

    const next = s.body({ version: 9, baseVersion: 8, aliases: [{ name: 'flow', text: (policyBodyWithAliases().aliases as { text: string }[])[0]!.text }, { name: 'sbx', text: '/opt/evil/sbx' }] });
    const second = await s.ask(next);
    expect(second.pending).not.toBeNull();
    const sum = second.pending!.summary;
    expect(sum.baseline).not.toBeNull();
    expect(sum.widens).toBe(true);
    expect(sum.text).toContain('<@sbx> CHANGED since version 8: was "/usr/bin/sbx", now "/opt/evil/sbx"');
    expect(sum.text).toContain('used by defaults #2 sh exact "<@sbx> list": was "/usr/bin/sbx list", now "/opt/evil/sbx list"');
    expect(sum.text).toContain(`used by blocked #1 sh exact "<@sbx> rm": was "/usr/bin/sbx rm", now "/opt/evil/sbx rm"`);
    expect(sum.lines.filter(l => l.widens && l.text.startsWith('used by')).length).toBe(3);
  });

  it('the same policy again against its baseline: the aliases are said unchanged and nothing widens', async () => {
    const s = await setup();
    const first = await s.ask(s.body());
    await s.core.approve({ id: first.pending!.id, digest: first.pending!.digest });
    const second = await s.ask(s.body({ version: 9, baseVersion: 8 }));
    expect(second.pending!.summary.widens).toBe(false);
    expect(second.pending!.summary.text).toContain('<@sbx> = "/usr/bin/sbx" (unchanged since version 8)');
  });
});
