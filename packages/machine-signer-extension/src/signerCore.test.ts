import { SIGNER_DOMAINS, verifyBody } from '@wadeck-app/machine-webcrypto';
import { describe, expect, it } from 'vitest';
import { aliasesBody, policyBody, requestsListBody, revocationBody } from '@wadeck-app/machine-webcrypto/test-support/signerBodies.js';
import { PASSPHRASE, WRONG_PASSPHRASE, fakeKeyKit, manualClock, memoryStorage } from '../test-support/fakes.js';
import { createSignerCore, ENABLE_DELAY_MS, PENDING_TIMEOUT_MS } from './signerCore.js';
import { EMPTY_STATE, type StoredState } from './storedState.js';

const ORIGIN = 'http://localhost:5173';
const OTHER_ORIGIN = 'http://localhost:6000';
const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));
// The request is prepared with real WebCrypto (a digest runs off the main thread): wait until the popup has something to show.
async function shownView(core: { view(): Promise<import('./signerCore.js').PopupView> }) {
  for (let i = 0; i < 200; i++) {
    const v = await core.view();
    if (v.pending !== null) {
      return v;
    }
    await settle();
  }
  return core.view();
}
const page = (origin = ORIGIN) => ({ origin, frameId: 0 });

async function setup(options: { paired?: boolean; custom?: number[]; keep?: string; signOnly?: boolean } = {}) {
  const kit = await fakeKeyKit();
  const clock = manualClock();
  const state: StoredState =
    options.paired === false
      ? { ...EMPTY_STATE }
      : { ...EMPTY_STATE, paired: true, keyId: kit.keyId, publicKey: kit.publicKey, origins: [ORIGIN], keyFile: kit.keyFile, signOnlyWithExtension: options.signOnly ?? false, keep: options.keep ?? '5', customMinutes: options.custom ?? [] };
  const storage = memoryStorage(options.paired === false ? undefined : state);
  const attention: string[] = [];
  const cleared: string[] = [];
  let n = 0;
  const core = createSignerCore({ clock, storage, unlockKey: kit.unlockKey, requestAttention: reason => attention.push(reason), clearAttention: () => cleared.push('cleared'), extVersion: '0.1.0', newId: () => `req-${++n}` });
  const signMessage = (domain: string, body: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ v: 1, type: 'sign', domain, body: 'adminKeyId' in body && extra.adminKeyId === undefined ? { ...body, adminKeyId: kit.keyId } : body, adminKeyId: kit.keyId, ...extra });
  /** Sends a sign request, shows it in the popup, waits the click delay and returns the pending view plus the reply promise. */
  async function ask(domain: string, body: Record<string, unknown>, extra: Record<string, unknown> = {}, origin = ORIGIN) {
    const reply = core.handleExternal(page(origin), signMessage(domain, body, extra));
    await settle();
    const view = await shownView(core);
    clock.advance(ENABLE_DELAY_MS);
    return { reply, view, pending: view.pending };
  }
  return { kit, clock, storage, attention, cleared, core, signMessage, ask };
}

const revocation = 'machine/revocation/v1';
const policy = 'machine/policy/v1';
const requestsList = 'machine/requests-list/v1';

describe('the attention (badge) is cleared as soon as a request is answered', () => {
  it('Refuse, Sign and a timeout each clear it; a request still waiting does not', async () => {
    const { core, ask, cleared, clock } = await setup();
    const first = await ask(revocation, revocationBody());
    expect(cleared).toEqual([]);
    await core.refuse(first.pending!.id);
    await first.reply;
    expect(cleared).toHaveLength(1);
    const second = await ask(revocation, revocationBody());
    expect(await core.approve({ id: second.pending!.id, digest: (second.pending as { digest: string }).digest, passphrase: PASSPHRASE })).toEqual({ ok: true });
    await second.reply;
    expect(cleared).toHaveLength(2);
    const third = await ask(revocation, revocationBody());
    clock.advance(PENDING_TIMEOUT_MS);
    await third.reply;
    expect(cleared).toHaveLength(3);
  });
});

describe('the gate: who may ask, and what is refused before anything is shown', () => {
  it('refuses a message that does not parse, with the same code and no echo', async () => {
    const { core } = await setup();
    const reply = await core.handleExternal(page(), { v: 1, type: 'sign', domain: 'pair-secret/v2', body: {}, adminKeyId: 'a'.repeat(32) });
    expect(reply).toMatchObject({ ok: false, code: 'unknown-domain' });
  });

  it('refuses a sender that is not the top frame of a web origin', async () => {
    const { core } = await setup();
    expect(await core.handleExternal({ origin: ORIGIN, frameId: 2 }, { v: 1, type: 'status' })).toMatchObject({ ok: false, code: 'origin-not-allowed' });
    expect(await core.handleExternal({ frameId: 0 }, { v: 1, type: 'status' })).toMatchObject({ ok: false, code: 'origin-not-allowed' });
  });

  it('sign, lock and setKeepUnlocked from an origin that did not pair say not-paired and show nothing', async () => {
    const { core, attention, signMessage } = await setup();
    expect(await core.handleExternal(page(OTHER_ORIGIN), signMessage(revocation, revocationBody()))).toMatchObject({ ok: false, code: 'not-paired' });
    expect(await core.handleExternal(page(OTHER_ORIGIN), { v: 1, type: 'lock' })).toMatchObject({ ok: false, code: 'not-paired' });
    expect(await core.handleExternal(page(OTHER_ORIGIN), { v: 1, type: 'setKeepUnlocked', keep: '1' })).toMatchObject({ ok: false, code: 'not-paired' });
    expect(attention).toEqual([]);
    expect((await core.view()).pending).toBeNull();
  });

  it('refuses a sign for another admin key than the pinned one (wrong-key)', async () => {
    const { core, signMessage } = await setup();
    const other = signMessage(revocation, { ...revocationBody(), adminKeyId: 'f'.repeat(32) }, { adminKeyId: 'f'.repeat(32) });
    const reply = await core.handleExternal(page(), other);
    expect(reply).toMatchObject({ ok: false, code: 'wrong-key' });
  });
});

describe('status: what the page may learn', () => {
  it('has exactly the fields of the spec and NEVER an expiry (review M4), even while unlocked', async () => {
    const { core, kit } = await setup();
    expect(await core.unlock(PASSPHRASE)).toEqual({ ok: true });
    const reply = await core.handleExternal(page(), { v: 1, type: 'status' });
    expect(Object.keys(reply as object).sort()).toEqual(['clockBound', 'domains', 'extVersion', 'keep', 'keyId', 'paired', 'protocols', 'signOnlyWithExtension', 'unlocked', 'v']);
    expect(reply).toMatchObject({ v: 1, paired: true, unlocked: true, keep: '5', keyId: kit.keyId, extVersion: '0.1.0', protocols: [1, 2] });
    expect(JSON.stringify(reply)).not.toMatch(/expires|deadline|until/i);
    // The page asks which documents this build signs BEFORE a click: the closed list of the build, nothing else.
    expect((reply as { domains: string[] }).domains).toEqual([...SIGNER_DOMAINS]);
  });

  it('an origin that did not pair sees paired false, no key id and locked', async () => {
    const { core } = await setup();
    await core.unlock(PASSPHRASE);
    expect(await core.handleExternal(page(OTHER_ORIGIN), { v: 1, type: 'status' })).toMatchObject({ paired: false, unlocked: false, keyId: null, signOnlyWithExtension: false });
  });

  it('reports a custom duration as the longest preset that is not longer (a page only knows the presets)', async () => {
    const { core } = await setup({ custom: [45], keep: '45' });
    expect(await core.handleExternal(page(), { v: 1, type: 'status' })).toMatchObject({ keep: '30' });
    const long = await setup({ custom: [90], keep: '90' });
    expect(await long.core.handleExternal(page(), { v: 1, type: 'status' })).toMatchObject({ keep: '60' });
  });
});

describe('pairing', () => {
  const proposal = (kit: Awaited<ReturnType<typeof fakeKeyKit>>) => ({ v: 1, type: 'pair', adminKeyId: kit.keyId, adminPublicKey: kit.publicKey });

  it('shows the origin and the proposed key in the popup, and saves nothing until the human completes it', async () => {
    const { core, kit, attention, storage } = await setup({ paired: false });
    const reply = core.handleExternal(page(), proposal(kit));
    await settle();
    const view = await shownView(core);
    expect(view.pending).toMatchObject({ kind: 'pair', origin: ORIGIN, adminKeyId: kit.keyId });
    expect(attention).toEqual(['pair']);
    expect(storage.saves).toEqual([]);
    await core.refuse(view.pending!.id);
    expect(await reply).toMatchObject({ ok: false, code: 'declined' });
    expect(storage.saves).toEqual([]);
  });

  async function startPair(s: Awaited<ReturnType<typeof setup>>) {
    const reply = s.core.handleExternal(page(), proposal(s.kit));
    await settle();
    const view = await shownView(s.core);
    s.clock.advance(ENABLE_DELAY_MS);
    return { reply, id: view.pending!.id };
  }

  it('needs the key id typed in (compared with machine status), the key file and the passphrase', async () => {
    const s = await setup({ paired: false });
    const { reply, id } = await startPair(s);
    const wrongTyped = await s.core.approvePair({ id, keyFile: s.kit.keyFile, passphrase: PASSPHRASE, typedKeyId: 'f'.repeat(32), enableSignOnly: false });
    expect(wrongTyped).toMatchObject({ ok: false, code: 'key-id-mismatch' });
    const wrongPass = await s.core.approvePair({ id, keyFile: s.kit.keyFile, passphrase: WRONG_PASSPHRASE, typedKeyId: s.kit.keyId, enableSignOnly: false });
    expect(wrongPass).toMatchObject({ ok: false, code: 'wrong-passphrase' });
    expect(s.storage.saves).toEqual([]);
    const ok = await s.core.approvePair({ id, keyFile: s.kit.keyFile, passphrase: PASSPHRASE, typedKeyId: s.kit.keyId, enableSignOnly: false });
    expect(ok).toEqual({ ok: true });
    expect(await reply).toEqual({ v: 1, ok: true });
  });

  it('refuses a key file of ANOTHER key than the one the page proposed', async () => {
    const s = await setup({ paired: false });
    const { id } = await startPair(s);
    const other = await fakeKeyKit();
    const r = await s.core.approvePair({ id, keyFile: other.keyFile, passphrase: PASSPHRASE, typedKeyId: s.kit.keyId, enableSignOnly: false });
    expect(r).toMatchObject({ ok: false });
    expect(s.storage.saves).toEqual([]);
  });

  it('stores the pairing: key, origin, the encrypted file, sign-only OFF unless its own box was ticked; never the passphrase', async () => {
    const s = await setup({ paired: false });
    const { id } = await startPair(s);
    await s.core.approvePair({ id, keyFile: s.kit.keyFile, passphrase: PASSPHRASE, typedKeyId: s.kit.keyId, enableSignOnly: false });
    const saved = s.storage.saves.at(-1)!;
    expect(saved).toMatchObject({ paired: true, keyId: s.kit.keyId, publicKey: s.kit.publicKey, origins: [ORIGIN], keyFile: s.kit.keyFile, signOnlyWithExtension: false });
    expect(JSON.stringify(saved)).not.toContain(PASSPHRASE);
    expect((await s.core.view()).unlocked).toBe(true);

    const t = await setup({ paired: false });
    const second = await startPair(t);
    await t.core.approvePair({ id: second.id, keyFile: t.kit.keyFile, passphrase: PASSPHRASE, typedKeyId: t.kit.keyId, enableSignOnly: true });
    expect(t.storage.saves.at(-1)).toMatchObject({ signOnlyWithExtension: true });
  });

  it('is refused when this extension is paired with another admin key', async () => {
    const { core } = await setup();
    const reply = await core.handleExternal(page(OTHER_ORIGIN), { v: 1, type: 'pair', adminKeyId: 'e'.repeat(32), adminPublicKey: 'A'.repeat(43) });
    expect(reply).toMatchObject({ ok: false, code: 'wrong-key' });
  });

  it('a second origin pairs for the same key with the passphrase only (the stored file is reused)', async () => {
    const s = await setup();
    const reply = s.core.handleExternal(page(OTHER_ORIGIN), proposal(s.kit));
    await settle();
    const view = await shownView(s.core);
    expect(view.pending).toMatchObject({ kind: 'pair', needsKeyFile: false });
    s.clock.advance(ENABLE_DELAY_MS);
    expect(await s.core.approvePair({ id: view.pending!.id, passphrase: PASSPHRASE, typedKeyId: s.kit.keyId, enableSignOnly: false })).toEqual({ ok: true });
    await reply;
    expect(s.storage.saves.at(-1)?.origins).toEqual([ORIGIN, OTHER_ORIGIN]);
  });
});

describe('pairing with the key file offered by the page (the passphrase is the only human step)', () => {
  const offer = (kit: Awaited<ReturnType<typeof fakeKeyKit>>, over: Record<string, unknown> = {}) => ({ v: 1, type: 'pair', adminKeyId: kit.keyId, adminPublicKey: kit.publicKey, keyFile: kit.keyFile, ...over });
  async function start(s: Awaited<ReturnType<typeof setup>>, message: Record<string, unknown>) {
    const reply = s.core.handleExternal(page(), message);
    await settle();
    const view = await shownView(s.core);
    s.clock.advance(ENABLE_DELAY_MS);
    return { reply, view, id: view.pending?.id ?? '' };
  }

  it('shows no key file and no key id to type; the passphrase alone pairs, and the offered file is the one stored', async () => {
    const s = await setup({ paired: false });
    const { reply, view, id } = await start(s, offer(s.kit));
    expect(view.pending).toMatchObject({ kind: 'pair', needsKeyFile: false });
    const wrong = await s.core.approvePair({ id, passphrase: WRONG_PASSPHRASE, typedKeyId: '', enableSignOnly: false });
    expect(wrong).toMatchObject({ ok: false, code: 'wrong-passphrase', message: expect.stringContaining('Nothing was paired') });
    expect(s.storage.saves).toEqual([]);
    expect(await s.core.approvePair({ id, passphrase: PASSPHRASE, typedKeyId: '', enableSignOnly: false })).toEqual({ ok: true });
    expect(await reply).toEqual({ v: 1, ok: true });
    expect(s.storage.saves.at(-1)).toMatchObject({ paired: true, keyId: s.kit.keyId, publicKey: s.kit.publicKey, keyFile: s.kit.keyFile });
  });

  it.each([
    ['another key id than the file', (o: Awaited<ReturnType<typeof fakeKeyKit>>) => ({ adminKeyId: 'e'.repeat(32), adminPublicKey: o.publicKey })],
    ['another public key than the file, same id', (o: Awaited<ReturnType<typeof fakeKeyKit>>) => ({ adminKeyId: o.keyId, adminPublicKey: 'A'.repeat(43) })],
  ])('refuses at once, shows nothing, stores nothing when the proposal has %s', async (_n, mutate) => {
    const s = await setup({ paired: false });
    const reply = await s.core.handleExternal(page(), offer(s.kit, mutate(s.kit)));
    expect(reply).toMatchObject({ ok: false, code: 'key-file-mismatch' });
    expect((reply as { message: string }).message).toMatch(/Refuse|press Pair again|machine status/);
    expect((await s.core.view()).pending).toBeNull();
    expect(s.attention).toEqual([]);
    expect(s.storage.saves).toEqual([]);
  });

  it('refuses a file of ANOTHER key than the proposal (id and public key of the proposal are consistent with each other, not with the file)', async () => {
    const s = await setup({ paired: false });
    const other = await fakeKeyKit();
    const reply = await s.core.handleExternal(page(), offer(s.kit, { keyFile: other.keyFile }));
    expect(reply).toMatchObject({ ok: false, code: 'key-file-mismatch' });
    expect(s.storage.saves).toEqual([]);
  });

  it.each([
    ['not JSON', 'hello', 'bad-key-file'],
    ['JSON without kdf and cipher', JSON.stringify({ v: 1, publicKey: 'A'.repeat(43) }), 'bad-key-file'],
    ['a public key that is not one', JSON.stringify({ v: 1, publicKey: 'zz', kdf: { name: 'x' }, cipher: { name: 'y' } }), 'bad-key-file'],
    ['an array', '[]', 'bad-key-file'],
    ['a hostile iterations text (it must never reach the popup)', JSON.stringify({ v: 1, publicKey: 'A'.repeat(43), kdf: { name: 'pbkdf2-sha256', iterations: 'ATTACKER TEXT'.repeat(50), salt: 'A'.repeat(22) }, cipher: { name: 'aes-256-gcm', iv: 'A'.repeat(16) }, ciphertext: 'A'.repeat(32) }), 'bad-key-file'],
    ['a cost of 20 million+ iterations', JSON.stringify({ v: 1, publicKey: 'A'.repeat(43), kdf: { name: 'pbkdf2-sha256', iterations: 99_000_000, salt: 'A'.repeat(22) }, cipher: { name: 'aes-256-gcm', iv: 'A'.repeat(16) }, ciphertext: 'A'.repeat(32) }), 'bad-key-file'],
  ])('refuses a key file that is %s, without echoing it', async (_n, text, code) => {
    const s = await setup({ paired: false });
    const reply = await s.core.handleExternal(page(), offer(s.kit, { keyFile: text }));
    expect(reply).toMatchObject({ ok: false, code });
    expect(JSON.stringify(reply)).not.toContain(text === '[]' ? 'never' : text.slice(0, 20));
    expect((await s.core.view()).pending).toBeNull();
    expect(s.storage.saves).toEqual([]);
  });

  it('refuses a key file above 64 KiB (the message parser, before the core)', async () => {
    const s = await setup({ paired: false });
    const reply = await s.core.handleExternal(page(), offer(s.kit, { keyFile: 'x'.repeat(64 * 1024 + 1) }));
    expect(reply).toMatchObject({ ok: false, code: 'too-large' });
    expect(s.storage.saves).toEqual([]);
  });

  it('a file the attacker encrypted with HIS passphrase, with a consistent proposal: shown, but the passphrase of the human opens nothing and nothing is stored', async () => {
    const s = await setup({ paired: false });
    const attacker = await fakeKeyKit({ passphrase: 'the attacker passphrase 4242' });
    const { id, view } = await start(s, offer(attacker));
    expect(view.pending).toMatchObject({ kind: 'pair', adminKeyId: attacker.keyId });
    const typed = await s.core.approvePair({ id, passphrase: PASSPHRASE, typedKeyId: '', enableSignOnly: false });
    expect(typed).toMatchObject({ ok: false, code: 'wrong-passphrase' });
    expect(s.storage.saves).toEqual([]);
  });

  it('a request refused while the passphrase is being checked is never paired afterwards', async () => {
    const s = await setup({ paired: false });
    const { reply, id } = await start(s, offer(s.kit));
    const approving = s.core.approvePair({ id, passphrase: PASSPHRASE, typedKeyId: '', enableSignOnly: false });
    await s.core.refuse(id);
    expect(await approving).toMatchObject({ ok: false });
    expect(await reply).toMatchObject({ ok: false, code: 'declined' });
    expect(s.storage.saves).toEqual([]);
    expect((await s.core.view()).paired).toBe(false);
  });

  it('a second origin of the same key keeps the stored file and needs the passphrase only', async () => {
    const s = await setup();
    const reply = s.core.handleExternal(page(OTHER_ORIGIN), offer(s.kit));
    await settle();
    const view = await shownView(s.core);
    s.clock.advance(ENABLE_DELAY_MS);
    expect(view.pending).toMatchObject({ kind: 'pair', needsKeyFile: false });
    expect(await s.core.approvePair({ id: view.pending!.id, passphrase: PASSPHRASE, typedKeyId: '', enableSignOnly: false })).toEqual({ ok: true });
    await reply;
    expect(s.storage.saves.at(-1)?.origins).toEqual([ORIGIN, OTHER_ORIGIN]);
  });

  it('without a key file in the message (an older page) the popup still has to ask the file and the typed id', async () => {
    const s = await setup({ paired: false });
    const { id, view } = await start(s, { v: 1, type: 'pair', adminKeyId: s.kit.keyId, adminPublicKey: s.kit.publicKey });
    expect(view.pending).toMatchObject({ needsKeyFile: true });
    expect(await s.core.approvePair({ id, keyFile: s.kit.keyFile, passphrase: PASSPHRASE, typedKeyId: '', enableSignOnly: false })).toMatchObject({ ok: false, code: 'key-id-mismatch' });
  });
});

describe('a signature: one request, one summary, one click', () => {
  it('shows the summary built from the body, the page label apart, and asks the window to open', async () => {
    const s = await setup();
    const { pending } = await s.ask(revocation, revocationBody(), { label: 'Revoke old laptop' });
    expect(pending).toMatchObject({ kind: 'sign', origin: ORIGIN, domain: revocation, pageLabel: 'Revoke old laptop' });
    if (pending?.kind !== 'sign') {
      throw new Error('not a sign request');
    }
    expect(pending.summary.text).not.toContain('Revoke old laptop');
    expect(pending.summary.text).toMatch(/11111111-1111-4111-8111-111111111111/);
    expect(s.attention).toEqual(['sign']);
  });

  it('a click signs the exact body; the signature verifies with the pinned key; the passphrase is asked when the key is locked', async () => {
    const s = await setup();
    const { reply, pending } = await s.ask(revocation, revocationBody());
    const locked = await s.core.approve({ id: pending!.id, digest: (pending as { digest: string }).digest });
    expect(locked).toMatchObject({ ok: false, code: 'passphrase-needed' });
    const done = await s.core.approve({ id: pending!.id, digest: (pending as { digest: string }).digest, passphrase: PASSPHRASE });
    expect(done).toEqual({ ok: true });
    const answer = (await reply) as { ok: true; signed: { body: Record<string, never>; signature: string } };
    expect(answer.ok).toBe(true);
    expect(await verifyBody(revocation, answer.signed as never, s.kit.publicKey)).toBe(true);
    expect(JSON.stringify(answer)).not.toContain(PASSPHRASE);
    expect((await s.core.view()).pending).toBeNull();
  });

  it('an unlocked key within its window signs a narrowing document with the click alone, and restarts the idle timeout', async () => {
    const s = await setup();
    await s.core.unlock(PASSPHRASE);
    s.clock.advance(4 * 60_000);
    const { reply, pending } = await s.ask(requestsList, requestsListBody());
    expect(pending).toMatchObject({ needsPassphrase: false });
    expect(await s.core.approve({ id: pending!.id, digest: (pending as { digest: string }).digest })).toEqual({ ok: true });
    expect(((await reply) as { ok: boolean }).ok).toBe(true);
    s.clock.advance(4 * 60_000);
    expect((await s.core.view()).unlocked).toBe(true);
  });

  it('a signature that widens rights needs only the click while the key is unlocked (user order 2026-12-19)', async () => {
    const s = await setup();
    await s.core.unlock(PASSPHRASE);
    const { reply, pending } = await s.ask(policy, policyBody());
    expect(pending).toMatchObject({ needsPassphrase: false });
    const digest = (pending as { digest: string }).digest;
    expect(await s.core.approve({ id: pending!.id, digest })).toEqual({ ok: true });
    expect(((await reply) as { ok: boolean }).ok).toBe(true);
    expect((await s.core.view()).unlocked).toBe(true);
  });

  it('a signature that widens rights asks the passphrase when the key is locked, and says so', async () => {
    const s = await setup();
    const { pending } = await s.ask(policy, policyBody());
    expect(pending).toMatchObject({ needsPassphrase: true });
    const digest = (pending as { digest: string }).digest;
    expect(await s.core.approve({ id: pending!.id, digest })).toMatchObject({ ok: false, code: 'passphrase-needed', message: expect.stringMatching(/locked/) });
    expect(await s.core.approve({ id: pending!.id, digest, passphrase: WRONG_PASSPHRASE })).toMatchObject({ ok: false, code: 'wrong-passphrase' });
    expect((await s.core.view()).pending).not.toBeNull();
  });

  it('with "Ask every time" nothing stays unlocked after the signature', async () => {
    const s = await setup({ keep: 'ask' });
    const { pending } = await s.ask(revocation, revocationBody());
    await s.core.approve({ id: pending!.id, digest: (pending as { digest: string }).digest, passphrase: PASSPHRASE });
    expect((await s.core.view()).unlocked).toBe(false);
  });

  it('refuses a click that carries the digest of another request (review H3)', async () => {
    const s = await setup();
    const { pending } = await s.ask(revocation, revocationBody());
    expect(await s.core.approve({ id: pending!.id, digest: 'f'.repeat(64), passphrase: PASSPHRASE })).toMatchObject({ ok: false, code: 'digest-mismatch' });
    expect(await s.core.approve({ id: 'req-999', digest: (pending as { digest: string }).digest, passphrase: PASSPHRASE })).toMatchObject({ ok: false, code: 'no-such-request' });
  });

  it('Sign is not accepted before the short delay after the request was first shown (review H3)', async () => {
    const s = await setup();
    const reply = s.core.handleExternal(page(), s.signMessage(revocation, revocationBody()));
    await settle();
    const view = await shownView(s.core);
    const digest = (view.pending as { digest: string }).digest;
    expect(await s.core.approve({ id: view.pending!.id, digest, passphrase: PASSPHRASE })).toMatchObject({ ok: false, code: 'too-soon' });
    s.clock.advance(ENABLE_DELAY_MS);
    expect(await s.core.approve({ id: view.pending!.id, digest, passphrase: PASSPHRASE })).toEqual({ ok: true });
    await reply;
  });

  it('one request at a time: a second one is refused busy, and does not replace the one on screen', async () => {
    const s = await setup();
    const first = await s.ask(revocation, revocationBody());
    const second = await s.core.handleExternal(page(), s.signMessage(requestsList, requestsListBody()));
    expect(second).toMatchObject({ ok: false, code: 'busy' });
    expect((await s.core.view()).pending?.id).toBe(first.pending!.id);
  });

  it('Refuse answers declined and signs nothing; the next request is accepted', async () => {
    const s = await setup();
    const { reply, pending } = await s.ask(revocation, revocationBody());
    await s.core.refuse(pending!.id);
    expect(await reply).toMatchObject({ ok: false, code: 'declined' });
    const next = await s.ask(requestsList, requestsListBody());
    expect(next.pending).not.toBeNull();
  });

  it('nobody answers: the request ends declined after the timeout and frees the slot', async () => {
    const s = await setup();
    const { reply } = await s.ask(revocation, revocationBody());
    s.clock.advance(PENDING_TIMEOUT_MS);
    expect(await reply).toMatchObject({ ok: false, code: 'declined', message: expect.stringMatching(/no one answered/i) });
    expect((await s.core.view()).pending).toBeNull();
  });

  it('a request that hides a granted item cannot be signed until the full list was shown', async () => {
    const s = await setup();
    const big = policyBody() as { defaults: unknown[] };
    big.defaults = Array.from({ length: 40 }, (_, i) => ({ shell: 'bash', command: `orch status ${i}` }));
    const { reply, pending } = await s.ask(policy, big as never);
    expect(pending).toMatchObject({ kind: 'sign' });
    const digest = (pending as { digest: string }).digest;
    expect(await s.core.approve({ id: pending!.id, digest, passphrase: PASSPHRASE })).toMatchObject({ ok: false, code: 'show-full-list' });
    expect(await s.core.showFull(pending!.id)).toEqual({ ok: true });
    const shown = (await s.core.view()).pending as { summary: { omitted: number } };
    expect(shown.summary.omitted).toBe(0);
    expect(await s.core.approve({ id: pending!.id, digest, passphrase: PASSPHRASE })).toEqual({ ok: true });
    expect(((await reply) as { ok: boolean }).ok).toBe(true);
  });

  it('a request the human SIGNED does not count against the limit: a flow of N documents works, N explicit clicks (N > 5)', async () => {
    const s = await setup();
    for (let i = 0; i < 8; i++) {
      const asked = await s.ask(aliasesDomainOf(), aliasesBody());
      const pending = asked.pending!;
      expect(await s.core.approve({ id: pending.id, digest: pending.digest, ...(i === 0 ? { passphrase: PASSPHRASE } : {}) })).toEqual({ ok: true });
      expect(((await asked.reply) as { ok: boolean }).ok).toBe(true);
    }
  });

  it('refused, closed and expired requests still count (a page that only floods is stopped), even after eight signed ones', async () => {
    const s = await setup();
    for (let i = 0; i < 8; i++) {
      const asked = await s.ask(aliasesDomainOf(), aliasesBody());
      await s.core.approve({ id: asked.pending!.id, digest: asked.pending!.digest, ...(i === 0 ? { passphrase: PASSPHRASE } : {}) });
      await asked.reply;
    }
    for (let i = 0; i < 5; i++) {
      const r = s.core.handleExternal(page(), s.signMessage(aliasesDomainOf(), aliasesBody()));
      await settle();
      await s.core.refuse((await shownView(s.core)).pending!.id);
      await r;
    }
    expect(await s.core.handleExternal(page(), s.signMessage(aliasesDomainOf(), aliasesBody()))).toMatchObject({ ok: false, code: 'busy', message: expect.stringMatching(/too many/i) });
  });

  it('limits how often a page can open the window (review H2)', async () => {
    const s = await setup();
    for (let i = 0; i < 5; i++) {
      const r = s.core.handleExternal(page(), s.signMessage(aliasesDomainOf(), aliasesBody()));
      await settle();
      await s.core.refuse((await shownView(s.core)).pending!.id);
      await r;
    }
    expect(await s.core.handleExternal(page(), s.signMessage(aliasesDomainOf(), aliasesBody()))).toMatchObject({ ok: false, code: 'busy', message: expect.stringMatching(/too many/i) });
    s.clock.advance(60_000);
    const again = s.core.handleExternal(page(), s.signMessage(aliasesDomainOf(), aliasesBody()));
    await settle();
    expect((await shownView(s.core)).pending).not.toBeNull();
    await s.core.refuse((await s.core.view()).pending!.id);
    await again;
  });
});

function aliasesDomainOf(): string {
  return 'machine/aliases/v1';
}

describe('the unlock timing is the one of the page, with the user durations', () => {
  it('unlocks for the chosen keep, counts down and locks itself', async () => {
    const s = await setup();
    expect(await s.core.unlock(PASSPHRASE)).toEqual({ ok: true });
    const view = await s.core.view();
    expect(view).toMatchObject({ unlocked: true, keep: '5', expiresAt: s.clock.now() + 300_000 });
    s.clock.advance(300_000);
    expect((await s.core.view()).unlocked).toBe(false);
    expect(await s.core.handleExternal(page(), { v: 1, type: 'status' })).toMatchObject({ unlocked: false });
  });

  it('a wrong passphrase says so and keeps nothing; "ask" says nothing is kept', async () => {
    const s = await setup();
    expect(await s.core.unlock(WRONG_PASSPHRASE)).toMatchObject({ ok: false, code: 'wrong-passphrase' });
    const a = await setup({ keep: 'ask' });
    expect(await a.core.unlock(PASSPHRASE)).toMatchObject({ ok: false, code: 'nothing-kept', message: expect.stringMatching(/Ask every time/) });
  });

  it('Lock now locks at once', async () => {
    const s = await setup();
    await s.core.unlock(PASSPHRASE);
    await s.core.lockNow();
    expect((await s.core.view()).unlocked).toBe(false);
  });

  it('Extend adds 5 minutes, bounded by the longest choice', async () => {
    const s = await setup();
    await s.core.unlock(PASSPHRASE);
    await s.core.extend();
    expect((await s.core.view()).expiresAt).toBe(s.clock.now() + 600_000);
  });

  it('Extend +1 h adds an hour, bounded by the longest choice; another duration is refused', async () => {
    const s = await setup({ custom: [240], keep: '5' });
    await s.core.unlock(PASSPHRASE);
    const before = (await s.core.view()).expiresAt as number;
    expect(await s.core.extend(60)).toEqual({ ok: true });
    expect((await s.core.view()).expiresAt).toBe(before + 3_600_000);
    expect(await s.core.extend(7)).toMatchObject({ ok: false });
  });

  it('the user adds a duration: validated, persisted, usable; a bad one is refused with the rule', async () => {
    const s = await setup();
    expect(await s.core.addCustomMinutes('45')).toEqual({ ok: true });
    expect(s.storage.saves.at(-1)?.customMinutes).toEqual([45]);
    expect((await s.core.view()).options.map(o => o.value)).toContain('45');
    expect(await s.core.setKeep('45')).toEqual({ ok: true });
    expect(s.storage.saves.at(-1)?.keep).toBe('45');
    await s.core.unlock(PASSPHRASE);
    expect((await s.core.view()).expiresAt).toBe(s.clock.now() + 45 * 60_000);

    expect(await s.core.addCustomMinutes('241')).toMatchObject({ ok: false, code: 'bad-duration', message: expect.stringMatching(/240/) });
    expect(await s.core.addCustomMinutes('45')).toMatchObject({ ok: false, message: expect.stringMatching(/already/) });
    expect(await s.core.addCustomMinutes('15')).toMatchObject({ ok: false, message: expect.stringMatching(/already a choice/) });
    expect(await s.core.setKeep('77')).toMatchObject({ ok: false, code: 'bad-duration' });
  });

  it('at most the allowed number of user durations', async () => {
    const s = await setup();
    for (const m of ['2', '3', '4', '6', '7', '8', '9', '10']) expect(await s.core.addCustomMinutes(m)).toEqual({ ok: true });
    expect(await s.core.addCustomMinutes('11')).toMatchObject({ ok: false, message: expect.stringMatching(/at most 8/) });
  });

  it('removing the duration in use falls back to the default, and says so', async () => {
    const s = await setup({ custom: [45], keep: '45' });
    const r = await s.core.removeCustomMinutes(45);
    expect(r).toMatchObject({ ok: true, message: expect.stringMatching(/1 h/) });
    expect(s.storage.saves.at(-1)).toMatchObject({ keep: '60', customMinutes: [] });
    expect(await s.core.removeCustomMinutes(45)).toMatchObject({ ok: false });
  });

  it('Extend uses the longest choice including the user durations', async () => {
    const s = await setup({ custom: [240], keep: '240' });
    await s.core.unlock(PASSPHRASE);
    for (let i = 0; i < 100; i++) await s.core.extend();
    expect((await s.core.view()).expiresAt).toBe(s.clock.now() + 240 * 60_000);
  });
});

describe('the page and the timing (open question 18)', () => {
  it('a page can lock', async () => {
    const s = await setup();
    await s.core.unlock(PASSPHRASE);
    expect(await s.core.handleExternal(page(), { v: 1, type: 'lock' })).toEqual({ v: 1, ok: true });
    expect((await s.core.view()).unlocked).toBe(false);
  });

  it('a page can keep or shorten the window with no click, and it is remembered', async () => {
    const s = await setup();
    expect(await s.core.handleExternal(page(), { v: 1, type: 'setKeepUnlocked', keep: '1' })).toEqual({ v: 1, ok: true });
    expect(s.storage.saves.at(-1)?.keep).toBe('1');
    expect((await s.core.view()).pending).toBeNull();
  });

  it('a page cannot lengthen it: the popup must click', async () => {
    const s = await setup();
    const reply = s.core.handleExternal(page(), { v: 1, type: 'setKeepUnlocked', keep: '60' });
    await settle();
    const view = await shownView(s.core);
    expect(view.pending).toMatchObject({ kind: 'keep-change', to: '60' });
    expect(s.storage.saves).toEqual([]);
    s.clock.advance(ENABLE_DELAY_MS);
    expect(await s.core.approve({ id: view.pending!.id, digest: (view.pending as { digest: string }).digest })).toEqual({ ok: true });
    expect(await reply).toEqual({ v: 1, ok: true });
    expect(s.storage.saves.at(-1)?.keep).toBe('60');
  });

  it('a page never names a user duration: the parser refuses it', async () => {
    const s = await setup({ custom: [45] });
    expect(await s.core.handleExternal(page(), { v: 1, type: 'setKeepUnlocked', keep: '45' })).toMatchObject({ ok: false, code: 'wrong-type' });
  });

  it('shortening below a custom duration in use is free, lengthening above it needs a click', async () => {
    const s = await setup({ custom: [45], keep: '45' });
    expect(await s.core.handleExternal(page(), { v: 1, type: 'setKeepUnlocked', keep: '30' })).toEqual({ v: 1, ok: true });
    const t = await setup({ custom: [45], keep: '45' });
    const reply = t.core.handleExternal(page(), { v: 1, type: 'setKeepUnlocked', keep: '60' });
    await settle();
    expect((await shownView(t.core)).pending).toMatchObject({ kind: 'keep-change' });
    await t.core.refuse((await t.core.view()).pending!.id);
    expect(await reply).toMatchObject({ ok: false, code: 'declined' });
  });
});

describe('sign-only setting: switched off only from the popup, with the passphrase', () => {
  it('needs the passphrase', async () => {
    const s = await setup({ signOnly: true });
    expect(await s.core.setSignOnly(false, WRONG_PASSPHRASE)).toMatchObject({ ok: false, code: 'wrong-passphrase' });
    expect((await s.core.view()).signOnlyWithExtension).toBe(true);
    expect(await s.core.setSignOnly(false, PASSPHRASE)).toEqual({ ok: true });
    expect(s.storage.saves.at(-1)?.signOnlyWithExtension).toBe(false);
  });

  it('switching it on is safer and needs no passphrase', async () => {
    const s = await setup();
    expect(await s.core.setSignOnly(true)).toEqual({ ok: true });
    expect(s.storage.saves.at(-1)?.signOnlyWithExtension).toBe(true);
  });

  it('no message of the page can change it (the protocol has none)', async () => {
    const s = await setup({ signOnly: true });
    expect(await s.core.handleExternal(page(), { v: 1, type: 'setSignOnly', value: false })).toMatchObject({ ok: false, code: 'unknown-type' });
  });
});

describe('damaged stored data is loud', () => {
  it('every call says what is wrong and signs nothing', async () => {
    const kit = await fakeKeyKit();
    const storage = memoryStorage();
    storage.raw = { v: 1, junk: true };
    const core = createSignerCore({ clock: manualClock(), storage, unlockKey: kit.unlockKey, requestAttention: () => {}, extVersion: '0.1.0', newId: () => 'x' });
    expect(await core.handleExternal(page(), { v: 1, type: 'status' })).toMatchObject({ ok: false, code: 'damaged-state', message: expect.stringMatching(/damaged.*junk/) });
    await expect(core.view()).rejects.toThrow(/damaged/);
  });
});
