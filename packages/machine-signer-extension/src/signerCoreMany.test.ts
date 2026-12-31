import { verifyBody } from '@wadeck-app/machine-webcrypto';
import { describe, expect, it } from 'vitest';
import { newPair } from '@wadeck-app/machine-webcrypto/test-support/kit.js';
import { U1, noticeRecipientsBody, policyBody } from '@wadeck-app/machine-webcrypto/test-support/signerBodies.js';
import { PASSPHRASE, WRONG_PASSPHRASE, fakeKeyKit, manualClock, memoryStorage } from '../test-support/fakes.js';
import { ENABLE_DELAY_MS, PENDING_TIMEOUT_MS, createSignerCore, type PopupView, type SignManyPendingView } from './signerCore.js';
import { EMPTY_STATE, type StoredState } from './storedState.js';

// `sign-many` (protocol 2): ONE click in the popup signs every document of one user action.

const ORIGIN = 'http://localhost:5173';
const page = (origin = ORIGIN, frameId = 0) => ({ origin, frameId });
const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));
const POLICY = 'machine/policy/v1';
const NOTICE = 'machine/notice-recipients/v1';

async function setup(options: { unlocked?: boolean } = {}) {
  const kit = await fakeKeyKit();
  const clock = manualClock();
  const state: StoredState = { ...EMPTY_STATE, paired: true, keyId: kit.keyId, publicKey: kit.publicKey, origins: [ORIGIN], keyFile: kit.keyFile, keep: '5' };
  const storage = memoryStorage(state);
  const attention: string[] = [];
  let n = 0;
  const core = createSignerCore({ clock, storage, unlockKey: kit.unlockKey, requestAttention: r => attention.push(r), extVersion: '0.1.0', newId: () => `req-${++n}` });
  if (options.unlocked === true) {
    await core.unlock(PASSPHRASE);
  }
  const recipient = newPair().publicKey;
  const policyOf = (version: number, base: number, commands: string[]) => {
    const { deny: _deny, ...rest } = policyBody();
    return { ...rest, v: 1, target: U1, version, baseVersion: base, adminKeyId: kit.keyId, defaults: commands.map(command => ({ shell: 'sh', command })), peers: {} };
  };
  const items = (commands: string[] = ['uptime', 'df', 'ls'], version = 8, base = 7) => [
    { kind: 'sign', domain: POLICY, body: policyOf(version, base, commands) },
    { kind: 'seal', docKind: 'policy', of: 0, to: U1, recipientIdentityPublicKey: recipient },
    { kind: 'sign', domain: NOTICE, body: { ...noticeRecipientsBody(), adminKeyId: kit.keyId } },
    { kind: 'seal', docKind: 'notice-recipients', of: 2, to: U1, recipientIdentityPublicKey: recipient },
  ];
  const message = (its: unknown[] = items(), extra: Record<string, unknown> = {}) => ({ v: 2, type: 'sign-many', adminKeyId: kit.keyId, items: its, ...extra });
  async function view(): Promise<PopupView> {
    for (let i = 0; i < 200; i++) {
      const v = await core.view();
      if (v.pending !== null) {
        return v;
      }
      await settle();
    }
    return core.view();
  }
  async function ask(its: unknown[] = items(), extra: Record<string, unknown> = {}) {
    const reply = core.handleExternal(page(), message(its, extra));
    await settle();
    const v = await view();
    clock.advance(ENABLE_DELAY_MS);
    return { reply, view: v, pending: v.pending as SignManyPendingView | null };
  }
  return { kit, clock, storage, attention, core, ask, items, message, view };
}

describe('sign-many: the gate', () => {
  it('an origin that did not pair says not-paired and shows nothing; a non-top frame is refused', async () => {
    const s = await setup();
    expect(await s.core.handleExternal(page('http://localhost:6000'), s.message())).toMatchObject({ ok: false, code: 'not-paired' });
    expect(await s.core.handleExternal(page(ORIGIN, 3), s.message())).toMatchObject({ ok: false, code: 'origin-not-allowed' });
    expect(s.attention).toEqual([]);
    expect((await s.core.view()).pending).toBeNull();
  });

  it('refuses another admin key (wrong-key) and a v1 sign-many (bad-version)', async () => {
    const s = await setup();
    const other = 'f'.repeat(32);
    const foreign = s.items().map(i => (i.kind === 'sign' ? { ...i, body: { ...i.body, adminKeyId: other } } : i));
    expect(await s.core.handleExternal(page(), s.message(foreign, { adminKeyId: other }))).toMatchObject({ ok: false, code: 'wrong-key' });
    // A body that names another key than the message is refused by the parser.
    expect(await s.core.handleExternal(page(), { ...s.message(), adminKeyId: other })).toMatchObject({ ok: false, code: 'key-mismatch' });
    expect(await s.core.handleExternal(page(), { ...s.message(), v: 1 })).toMatchObject({ ok: false, code: 'bad-version' });
  });

  it('v1 sign still works next to it', async () => {
    const s = await setup({ unlocked: true });
    const reply = s.core.handleExternal(page(), { v: 1, type: 'sign', domain: POLICY, body: s.items()[0]!.body, adminKeyId: s.kit.keyId });
    await settle();
    const v = await s.view();
    s.clock.advance(ENABLE_DELAY_MS);
    const p = v.pending as { id: string; digest: string };
    expect(await s.core.approve({ id: p.id, digest: p.digest })).toEqual({ ok: true });
    expect(await reply).toMatchObject({ ok: true, signed: { signature: expect.any(String) } });
  });
});

describe('sign-many: one click signs every document', () => {
  it('shows ONE request with the whole action, and ONE approve returns every result in order', async () => {
    const s = await setup({ unlocked: true });
    const { reply, pending } = await s.ask();
    expect(pending).toMatchObject({ kind: 'sign-many', documents: 4, needsPassphrase: false });
    expect(pending!.headline).toBe('Allow 3 commands on machine 11111111');
    expect(s.attention).toEqual(['sign']);
    expect(await s.core.approve({ id: pending!.id, digest: pending!.digest })).toEqual({ ok: true });
    const r = (await reply) as { v: number; ok: boolean; results: Array<{ kind: string; signed?: never; document?: never }> };
    expect(r.v).toBe(2);
    expect(r.results.map(x => x.kind)).toEqual(['signed', 'sealed', 'signed', 'sealed']);
    expect(await verifyBody(POLICY, r.results[0]!.signed as never, s.kit.publicKey)).toBe(true);
    expect(await verifyBody(NOTICE, r.results[2]!.signed as never, s.kit.publicKey)).toBe(true);
    expect((await s.core.view()).pending).toBeNull();
  });

  it('refusing refuses all: declined, nothing signed, no baseline kept', async () => {
    const s = await setup({ unlocked: true });
    const { reply, pending } = await s.ask();
    expect(await s.core.refuse(pending!.id)).toEqual({ ok: true });
    expect(await reply).toMatchObject({ ok: false, code: 'declined' });
    expect((s.storage.raw as StoredState).baselines).toEqual({});
  });

  it('times out as a sign does: declined after 110 s', async () => {
    const s = await setup({ unlocked: true });
    const { reply } = await s.ask();
    s.clock.advance(PENDING_TIMEOUT_MS);
    expect(await reply).toMatchObject({ ok: false, code: 'declined' });
  });

  it('a locked key needs the passphrase typed in approve; a wrong one signs nothing and the request stays', async () => {
    const s = await setup();
    const { reply, pending } = await s.ask();
    expect(pending!.needsPassphrase).toBe(true);
    expect(await s.core.approve({ id: pending!.id, digest: pending!.digest })).toMatchObject({ ok: false, code: 'passphrase-needed' });
    expect(await s.core.approve({ id: pending!.id, digest: pending!.digest, passphrase: WRONG_PASSPHRASE })).toMatchObject({ ok: false, code: 'wrong-passphrase' });
    expect((await s.core.view()).pending).not.toBeNull();
    expect(await s.core.approve({ id: pending!.id, digest: pending!.digest, passphrase: PASSPHRASE })).toEqual({ ok: true });
    expect(await reply).toMatchObject({ ok: true });
    // The key is now held for the window, like after a sign.
    expect((await s.core.view()).unlocked).toBe(true);
  });

  it('too-soon inside the read delay, digest mismatch refused', async () => {
    const s = await setup({ unlocked: true });
    const reply = s.core.handleExternal(page(), s.message());
    // `view` waits until the request is open: preparing it is async (real webcrypto), one macrotask is not enough on a slow runner.
    const v = (await s.view()).pending as SignManyPendingView;
    expect(await s.core.approve({ id: v.id, digest: v.digest })).toMatchObject({ ok: false, code: 'too-soon' });
    s.clock.advance(ENABLE_DELAY_MS);
    expect(await s.core.approve({ id: v.id, digest: 'x'.repeat(64) })).toMatchObject({ ok: false, code: 'digest-mismatch' });
    await s.core.refuse(v.id);
    await reply;
  });

  it('busy while another request is on screen', async () => {
    const s = await setup({ unlocked: true });
    const first = await s.ask();
    expect(await s.core.handleExternal(page(), s.message())).toMatchObject({ ok: false, code: 'busy' });
    await s.core.refuse(first.pending!.id);
    await first.reply;
  });

  it('a list too long to be on screen blocks Sign until the full list is shown, with the same digest', async () => {
    const s = await setup({ unlocked: true });
    const many = Array.from({ length: 40 }, (_, i) => `c${i}`);
    const { reply, pending } = await s.ask(s.items(many));
    expect(pending!.requireFullView).toBe(true);
    expect(await s.core.approve({ id: pending!.id, digest: pending!.digest })).toMatchObject({ ok: false, code: 'show-full-list' });
    expect(await s.core.showFull(pending!.id)).toEqual({ ok: true });
    const after = (await s.core.view()).pending as SignManyPendingView;
    expect(after.requireFullView).toBe(false);
    expect(after.digest).toBe(pending!.digest);
    expect(await s.core.approve({ id: after.id, digest: after.digest })).toEqual({ ok: true });
    await reply;
  });

  it('the page label stays apart; nothing secret is in the view or the reply', async () => {
    const s = await setup();
    const { reply, pending } = await s.ask(s.items(), { label: 'Allow on box' });
    expect(pending!.pageLabel).toBe('Allow on box');
    expect(pending!.headline).not.toContain('box');
    await s.core.approve({ id: pending!.id, digest: pending!.digest, passphrase: PASSPHRASE });
    const text = JSON.stringify([await reply, pending]);
    expect(text).not.toContain(PASSPHRASE);
    expect(text).not.toMatch(/privateKey|keyFile|ciphertext/);
  });

  it('every signed policy becomes the baseline: the next sign-many says what it adds', async () => {
    const s = await setup({ unlocked: true });
    const first = await s.ask(s.items(['uptime', 'df', 'ls']));
    await s.core.approve({ id: first.pending!.id, digest: first.pending!.digest });
    await first.reply;
    expect((s.storage.raw as StoredState).baselines[U1]?.body.version).toBe(8);
    const second = await s.ask(s.items(['uptime', 'df', 'ls', 'who'], 9, 8));
    expect(second.pending!.headline).toBe('Adds 1 command on machine 11111111');
    await s.core.refuse(second.pending!.id);
    await second.reply;
  });

  it('a failure while signing returns nothing (internal) and leaves no baseline', async () => {
    const s = await setup({ unlocked: true });
    // A policy that can no longer be applied (its end is before the extension clock): the seal cannot be built, so nothing at all is returned.
    const now = Math.floor(s.clock.now() / 1000);
    const expired = s.items();
    (expired[0]!.body as unknown as Record<string, number>).notBefore = now - 200;
    (expired[0]!.body as unknown as Record<string, number>).issuedAt = now - 200;
    (expired[0]!.body as unknown as Record<string, number>).notAfter = now - 100;
    const { reply, pending } = await s.ask(expired);
    expect(await s.core.approve({ id: pending!.id, digest: pending!.digest })).toMatchObject({ ok: false, code: 'internal' });
    await s.core.refuse(pending!.id);
    expect(await reply).toMatchObject({ ok: false, code: 'declined' });
    expect((s.storage.raw as StoredState).baselines).toEqual({});
  });
});
