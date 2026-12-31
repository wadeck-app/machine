import { encryptAdminKey, generateSigningKeyPair, keyId, signPolicy as coreSignPolicy, verifyPolicyRead, type PolicyBody, type SignedPolicy } from '@wadeck-app/machine-core';
import { unlockAdminKey, type UnlockedAdminKey } from '@wadeck-app/machine-webcrypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AllowApi, AllowContext } from './allowFlow.js';
import { BatchReadUnavailableError, ReadUnavailableError, WAKING_SHOWN_AFTER_MS, freshContext, freshContexts } from './policyReadFlow.js';
import { wakingStore } from './wakingStore.js';

// MACH-174 D2: what the page does with the key it holds BEFORE it builds a change of another machine: sign a policy-read, ask the daemon, use the verified base.

const PASSPHRASE = 'correct horse battery staple 7391';
const NOW = Math.floor(Date.now() / 1000);
const SELF = '22222222-2222-4222-8222-222222222222';
const PEER = '11111111-1111-4111-8111-111111111111';

const admin = generateSigningKeyPair();
const ADMIN_KEY_ID = keyId(admin.publicKey);
let key: UnlockedAdminKey;
beforeAll(async () => {
  key = await unlockAdminKey(JSON.stringify(encryptAdminKey(admin, PASSPHRASE)), PASSPHRASE, { extractable: false });
});
afterAll(() => key.lock());

const signedBase = (version: number): SignedPolicy =>
  coreSignPolicy({ v: 1, target: PEER, version, baseVersion: version - 1, adminKeyId: ADMIN_KEY_ID, issuedAt: NOW - 60, notBefore: NOW - 60, notAfter: NOW + 86400, defaults: [], peers: {} } as PolicyBody, admin.privateKeyPkcs8);

const other = (over: Partial<AllowContext> = {}): AllowContext => ({
  ok: true, target: { uuid: PEER, name: 'laptop' }, toSelf: false, policyMode: 'admin', adminKeyId: ADMIN_KEY_ID, adminPublicKey: admin.publicKey,
  current: signedBase(2), source: 'the last one signed here', delivery: 'inbox', noticeRecipients: { selfUuid: SELF, current: null }, ...over,
});

function apiAnswering(answer: unknown): AllowApi & { posts: Array<{ path: string; body: any }> } {
  const posts: Array<{ path: string; body: any }> = [];
  return { posts, elevate: async () => undefined, get: async () => { throw new Error('no GET expected'); }, post: async (path, body) => { posts.push({ path, body }); return answer; } };
}

describe('freshContext', () => {
  it('signs a policy-read for the target with the admin key, posts it, and builds on the VERIFIED base the daemon returns', async () => {
    const fresh = signedBase(5);
    const api = apiAnswering({ ok: true, read: true, target: { uuid: PEER, name: 'laptop' }, version: 5, highestSeen: 5, current: fresh, notes: ['the copy held here (version 2) was replaced by the one read (version 5)'], cache: { change: 'replaced' } });
    const out = await freshContext(api, key, other(), { onCopy: false });
    expect(out.context.current).toEqual(fresh);
    expect(out.notes).toEqual(['the copy held here (version 2) was replaced by the one read (version 5)']);
    expect(api.posts.map((p) => p.path)).toEqual(['/wake', '/policy-read']);
    expect(api.posts[1]?.body.machine).toBe(PEER);
    // The document that left the page is a policy-read the daemon (core) accepts, signed by the admin key, naming this machine and the target.
    const { body, signature } = api.posts[1]?.body.request;
    expect(body).toMatchObject({ source: SELF, target: PEER });
    expect(verifyPolicyRead({ body, signature }, { adminPublicKey: admin.publicKey, selfUuid: PEER, peerUuid: SELF, now: NOW })).toMatchObject({ ok: true });
  });

  it('a target with no policy yet: the base is nothing, and the page says so', async () => {
    const api = apiAnswering({ ok: true, read: true, target: { uuid: PEER, name: 'laptop' }, version: 0, highestSeen: 0, current: null, notes: ['laptop has no policy yet (version 0): this change builds from nothing.'], cache: { change: 'none' } });
    const out = await freshContext(api, key, other({ current: null }), { onCopy: false });
    expect(out.context.current).toBeNull();
    expect(out.notes[0]).toMatch(/no policy yet \(version 0\)/);
  });

  it('the machine itself needs no read: nothing is signed or posted', async () => {
    const api = apiAnswering(undefined);
    const ctx = other({ toSelf: true, target: { uuid: SELF, name: 'desktop' } });
    expect(await freshContext(api, key, ctx, { onCopy: false })).toEqual({ context: ctx, notes: [] });
    expect(api.posts).toEqual([]);
  });

  it('an unreachable target is a choice: the error carries the fix and the copy held, and nothing else is posted', async () => {
    const api = apiAnswering({ ok: true, read: false, target: { uuid: PEER, name: 'laptop' }, reason: 'unreachable', message: 'laptop cannot be reached (timeout): its policy cannot be read now', fix: 'start laptop and reload', notes: [], copy: { version: 2, current: signedBase(2) } });
    const error = await freshContext(api, key, other(), { onCopy: false }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ReadUnavailableError);
    expect(error).toMatchObject({ reason: 'unreachable', fix: 'start laptop and reload', copyVersion: 2, canSignOnCopy: true });
    expect((error as Error).message).toMatch(/laptop cannot be reached.*Start laptop and reload/s);
  });

  it('an old build with no copy held here offers NO way to sign on a copy (it could only fail)', async () => {
    const api = apiAnswering({ ok: true, read: false, target: { uuid: PEER, name: 'laptop' }, reason: 'peer-too-old', message: 'laptop runs a build that cannot tell its policy', fix: 'update it with `machine cli update` on that machine', notes: [], copy: { version: 0, current: null } });
    const error = await freshContext(api, key, other({ current: null }), { onCopy: false }).catch((e: unknown) => e);
    expect(error).toMatchObject({ reason: 'peer-too-old', canSignOnCopy: false });
  });

  it('the explicit choice to sign on the copy posts nothing and says loudly that it was not read', async () => {
    const api = apiAnswering(undefined);
    const ctx = other();
    const out = await freshContext(api, key, ctx, { onCopy: true });
    expect(api.posts).toEqual([]);
    expect(out.context).toBe(ctx);
    expect(out.notes).toEqual(['Built on the copy held here (version 2), NOT read from laptop: run `machine admin policy refresh laptop` first if another admin machine changed its policy']);
  });

  it('refuses a backend too old to send the uuid of this machine, with the fix, before signing anything', async () => {
    const api = apiAnswering(undefined);
    await expect(freshContext(api, key, other({ noticeRecipients: undefined as never }), { onCopy: false })).rejects.toThrow(/older than this page.*app-core-cli update/s);
    expect(api.posts).toEqual([]);
  });

  it('refuses an answer that is not a policy-read answer', async () => {
    await expect(freshContext(apiAnswering({ ok: true, nope: 1 }), key, other(), { onCopy: false })).rejects.toThrow(/unexpected answer.*update the machine module/s);
  });
});

describe('MACH-260: the page has sleeping targets woken BEFORE it signs their read, so the person signs once', () => {
  const asleep = () => ({ ok: true, read: false, target: { uuid: PEER, name: 'laptop' }, reason: 'unreachable', message: 'laptop cannot be reached (timeout): its policy cannot be read now', fix: 'check that laptop is powered and on the network, then sign again', notes: [], copy: { version: 2, current: signedBase(2) } });
  const read = () => ({ ok: true, read: true, version: 5, current: signedBase(5), notes: [] });

  function scripted(script: (path: string) => unknown) {
    const posts: Array<{ path: string; body: any }> = [];
    const api: AllowApi = { elevate: async () => undefined, get: async () => { throw new Error('no GET expected'); }, post: async (path, body) => { posts.push({ path, body }); return script(path); } };
    return { api, posts };
  }

  afterEach(() => vi.useRealTimers());

  it('asks for the wake, shows the machine as waking while it takes long, then signs one read', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const shown: string[][] = [];
    const { api, posts } = scripted((path) => {
      if (path === '/wake') {
        shown.push(wakingStore.names());
        vi.advanceTimersByTime(WAKING_SHOWN_AFTER_MS);
        shown.push(wakingStore.names());
        return { ok: true };
      }
      return read();
    });
    const out = await freshContext(api, key, other(), { onCopy: false });
    expect(out.context.current?.body.version).toBe(5);
    expect(posts.map((p) => p.path)).toEqual(['/wake', '/policy-read']);
    expect(posts[0]?.body).toEqual({ machine: PEER, ifConfigured: true });
    // Not said of a machine that answers at once.
    expect(shown).toEqual([[], ['laptop']]);
    expect(wakingStore.names()).toEqual([]);
  });

  it('the wake window ends with no answer: one plain failure with the cause and the next action, the copy still offered', async () => {
    const { api, posts } = scripted((path) => {
      if (path === '/wake') throw new Error('laptop did not answer within 60 s');
      return asleep();
    });
    const error = await freshContext(api, key, other(), { onCopy: false }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ReadUnavailableError);
    expect((error as Error).message).toMatch(/laptop did not wake: laptop did not answer within 60 s\. Nothing was signed\. Check that laptop is powered/);
    expect(error).toMatchObject({ canSignOnCopy: true, copyVersion: 2 });
    expect(posts.map((p) => p.path)).toEqual(['/wake', '/policy-read']);
  });

  it('a batch asks for every machine to read before the first signature', async () => {
    const SECOND = '33333333-3333-4333-8333-333333333333';
    const { api, posts } = scripted((path) => (path === '/wake' ? { ok: true } : read()));
    await freshContexts(api, key, [other(), other({ target: { uuid: SECOND, name: 'desk' } })], { copyFor: new Set() });
    expect(posts.map((p) => p.path)).toEqual(['/wake', '/wake', '/policy-read', '/policy-read']);
    expect(posts.slice(0, 2).map((p) => p.body.machine)).toEqual([PEER, SECOND]);
  });
});
