import { encryptAdminKey, generateSigningKeyPair, keyId, verifyRequestsList } from '@wadeck-app/machine-core';
import { describe, expect, it, vi } from 'vitest';
import { adminKeyHolder } from './adminKeyHolder.js';
import type { AllowApi } from './allowFlow.js';
import { elevateForRemote, fetchRemoteRequests, peekRemoteRequests, reachedBackend, type RemoteOutcome } from './remoteRequestsFlow.js';
import { assertNoPassphraseSent, extensionFor, resetExtensionRouteAfterEach } from './signer/extensionRoute.testUtil.js';

// The remote part of the Requests page without React: the PIN, the encrypted key, the unlock (passphrase), one read-only `requests-list` document signed
// per peer, locked again, then posted to the module backend. Real crypto (one unlock derives 600 000 PBKDF2 rounds: few tests here).

const PASSPHRASE = 'correct horse battery staple 7391';
const NOW = Math.floor(Date.now() / 1000);
const SELF = '22222222-2222-4222-8222-222222222222';
const THINK = '11111111-1111-4111-8111-111111111111';
const LAPTOP = '33333333-3333-4333-8333-333333333333';
const admin = generateSigningKeyPair();
const keyFile = JSON.stringify(encryptAdminKey(admin, PASSPHRASE));

const page = (name: string) => ({ machine: { uuid: THINK, name }, policyMode: 'admin', allow: { available: true, machine: { uuid: THINK, name }, note: '' }, count: 1, waiting: [], denyNote: '', pending: [], pendingTotal: 0, chainOk: true, chainText: '', notes: [] });

interface Sent { method: string; path: string; body?: unknown }
function stubApi(post: (path: string, body: unknown) => unknown): AllowApi & { sent: Sent[]; elevated: number } {
  const sent: Sent[] = [];
  const api = {
    sent,
    elevated: 0,
    async elevate() { api.elevated++; },
    async get(path: string) {
      sent.push({ method: 'GET', path });
      if (path === '/admin-key') {
        return { file: keyFile };
      }
      throw new Error(`no stub for GET ${path}`);
    },
    async post(path: string, body: unknown) {
      sent.push({ method: 'POST', path, body });
      return post(path, body);
    },
  };
  return api;
}

const first = { uuid: THINK, name: 'thinkcentre' };
const peers = [first, { uuid: LAPTOP, name: 'laptop' }];

describe('elevateForRemote', () => {
  it('asks the PIN and nothing else', async () => {
    const api = stubApi(() => ({}));
    await elevateForRemote(api);
    expect(api.elevated).toBe(1);
    expect(api.sent).toEqual([]);
  });
});

describe('fetchRemoteRequests', () => {
  it('signs ONE read-only document per peer with the admin key, for that peer and from this machine, and posts only {machine, request}', async () => {
    const api = stubApi((_p, body) => page((body as { machine: string }).machine === THINK ? 'thinkcentre' : 'laptop'));
    const out = await fetchRemoteRequests(api, { selfUuid: SELF, peers, passphrase: PASSPHRASE, now: NOW });
    expect(out.map((o) => [o.peer.name, o.ok])).toEqual([['thinkcentre', true], ['laptop', true]]);
    expect(api.sent.filter((s) => s.method === 'GET').map((s) => s.path)).toEqual(['/admin-key']);
    const posts = api.sent.filter((s) => s.method === 'POST');
    expect(posts.map((p) => p.path)).toEqual(['/requests/remote', '/requests/remote']);
    for (const [i, peer] of peers.entries()) {
      const body = posts[i]?.body as { machine: string; request: unknown };
      expect(Object.keys(body).sort()).toEqual(['machine', 'request']);
      expect(body.machine).toBe(peer.uuid);
      // What the peer would check: the admin signature, its own uuid as target, the uuid of this machine as the sender.
      expect(verifyRequestsList(body.request, { adminPublicKey: admin.publicKey, selfUuid: peer.uuid, peerUuid: SELF, now: NOW })).toMatchObject({ ok: true });
    }
    const ids = posts.map((p) => (p.body as { request: { body: { id: string; nonce: string } } }).request.body);
    expect(new Set(ids.map((b) => b.id)).size).toBe(2);
    expect(new Set(ids.map((b) => b.nonce)).size).toBe(2);
  });

  it('never lets the passphrase leave the page: nothing sent contains it', async () => {
    const api = stubApi(() => page('thinkcentre'));
    await fetchRemoteRequests(api, { selfUuid: SELF, peers: [first], passphrase: PASSPHRASE, now: NOW });
    expect(JSON.stringify(api.sent)).not.toContain(PASSPHRASE);
  });

  it('a wrong passphrase stops before anything is posted, and the message is the unlock one', async () => {
    const api = stubApi(() => page('thinkcentre'));
    await expect(fetchRemoteRequests(api, { selfUuid: SELF, peers, passphrase: 'not the passphrase', now: NOW })).rejects.toThrow(/passphrase/i);
    expect(api.sent.filter((s) => s.method === 'POST')).toEqual([]);
  });

  it('a peer that fails is reported with its own reason and the others are still loaded', async () => {
    const api = stubApi((_p, body) => {
      if ((body as { machine: string }).machine === THINK) {
        throw new Error('cannot reach thinkcentre: no address known; run `machine peer connect thinkcentre --address <host:port>`');
      }
      return page('laptop');
    });
    const out = await fetchRemoteRequests(api, { selfUuid: SELF, peers, passphrase: PASSPHRASE, now: NOW });
    expect(out[0]).toMatchObject({ ok: false, message: expect.stringMatching(/cannot reach thinkcentre.*peer connect/) });
    expect(out[1]).toMatchObject({ ok: true });
  });

  it('refuses an answer that is not a requests page, naming the fix (module older than the page)', async () => {
    const api = stubApi(() => ({ nope: 1 }));
    const out = await fetchRemoteRequests(api, { selfUuid: SELF, peers: [first], passphrase: PASSPHRASE, now: NOW });
    expect(out[0]).toMatchObject({ ok: false, message: expect.stringMatching(/unexpected answer.*update the machine module/s) });
  });

  it('says the signing is done BEFORE the first post (a slow peer must not keep the passphrase dialog open); a wrong passphrase never says it', async () => {
    const order: string[] = [];
    const api = stubApi(() => {
      order.push('post');
      return page('thinkcentre');
    });
    await fetchRemoteRequests(api, { selfUuid: SELF, peers, passphrase: PASSPHRASE, now: NOW, onSigned: () => order.push('signed') });
    expect(order).toEqual(['signed', 'post', 'post']);
    // The key is held (kept for the idle time) when it is announced: the next action needs no derivation.
    expect(adminKeyHolder.current()).not.toBeNull();
    adminKeyHolder.reset();
    let said = false;
    await expect(fetchRemoteRequests(stubApi(() => page('x')), { selfUuid: SELF, peers, passphrase: 'not the passphrase', now: NOW, onSigned: () => { said = true; } })).rejects.toThrow(/passphrase/i);
    expect(said).toBe(false);
  });

  it('no peer to ask is an error that says so, before the key is read', async () => {
    const api = stubApi(() => page('x'));
    await expect(fetchRemoteRequests(api, { selfUuid: SELF, peers: [], passphrase: PASSPHRASE, now: NOW })).rejects.toThrow(/no other trusted machine/);
    expect(api.sent).toEqual([]);
  });
});

describe('fetchRemoteRequests with the held key (decision 92)', () => {
  it('passphrase null signs with the held key: no key file read, no unlock, and a valid document per peer', async () => {
    adminKeyHolder.reset();
    const api = stubApi(() => page('thinkcentre'));
    await fetchRemoteRequests(api, { selfUuid: SELF, peers: [first], passphrase: PASSPHRASE, now: NOW });
    expect(adminKeyHolder.current()).not.toBeNull();
    const api2 = stubApi(() => page('thinkcentre'));
    const out = await fetchRemoteRequests(api2, { selfUuid: SELF, peers: [first], passphrase: null, now: NOW });
    expect(out[0]?.ok).toBe(true);
    expect(api2.sent.filter((s) => s.method === 'GET')).toEqual([]);
    const body = api2.sent.find((s) => s.method === 'POST')?.body as { request: unknown };
    expect(verifyRequestsList(body.request, { adminPublicKey: admin.publicKey, selfUuid: THINK, peerUuid: SELF, now: NOW })).toMatchObject({ ok: true });
    adminKeyHolder.reset();
  }, 120_000);

  it('null while locked says so with the fix and sends nothing', async () => {
    adminKeyHolder.reset();
    const api = stubApi(() => page('thinkcentre'));
    await expect(fetchRemoteRequests(api, { selfUuid: SELF, peers: [first], passphrase: null, now: NOW })).rejects.toThrow(/admin key is locked/i);
    expect(api.sent).toEqual([]);
  });
});

// Concurrency of the per-peer posts: fake timers, a stub whose answer time depends on the peer (no real wait, no load).
describe('the per-peer posts run concurrently', () => {
  const four = ['a', 'b', 'c', 'd', 'e', 'f'].map((n, i) => ({ uuid: `${i}0000000-0000-4000-8000-000000000000`, name: n }));
  const delayed = (delays: Record<string, number>, failing: string[] = []) => {
    let running = 0;
    let maxRunning = 0;
    const post = async (_path: string, body: unknown) => {
      const uuid = (body as { machine: string }).machine;
      const name = four.find((p) => p.uuid === uuid)?.name ?? 'x';
      running++;
      maxRunning = Math.max(maxRunning, running);
      try {
        await new Promise((r) => setTimeout(r, delays[name] ?? 0));
        if (failing.includes(name)) throw new Error(`cannot reach ${name}`);
        return page(name);
      } finally {
        running--;
      }
    };
    return { post, max: () => maxRunning };
  };

  it('peek: three peers, the middle one slow: the wait is the slowest, not the sum; the order is the peer list order', async () => {
    vi.useFakeTimers();
    try {
      const d = delayed({ a: 1000, b: 45_000, c: 1000 });
      const api = stubApi(d.post);
      let done = false;
      const promise = peekRemoteRequests(api, { peers: four.slice(0, 3) }).then((o) => {
        done = true;
        return o;
      });
      await vi.advanceTimersByTimeAsync(45_000);
      expect(done).toBe(true);
      const out = await promise;
      expect(out.map((o) => o.peer.name)).toEqual(['a', 'b', 'c']);
      expect(out.every((o) => o.ok)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('peek: a failing peer keeps its own message and hides nobody; one outcome per peer, in order', async () => {
    const d = delayed({ a: 30, b: 5, c: 1 }, ['b']);
    const out = await peekRemoteRequests(stubApi(d.post), { peers: four.slice(0, 3) });
    expect(out.map((o) => [o.peer.name, o.ok])).toEqual([['a', true], ['b', false], ['c', true]]);
    expect(out[1]).toMatchObject({ message: 'cannot reach b' });
  });

  it('peek: at most 4 posts are in flight for 6 peers, and all 6 are answered', async () => {
    vi.useFakeTimers();
    try {
      const d = delayed({ a: 100, b: 100, c: 100, d: 100, e: 100, f: 100 });
      const promise = peekRemoteRequests(stubApi(d.post), { peers: four });
      await vi.advanceTimersByTimeAsync(1000);
      const out = await promise;
      expect(out).toHaveLength(6);
      expect(d.max()).toBe(4);
    } finally {
      vi.useRealTimers();
    }
  });

  // No fake clock here: the key derivation (PBKDF2) is real work; the posts are held by hand instead.
  it('fetch: the three posts are in flight before any answer, onSigned is said first, the order and the error shape are kept', async () => {
    adminKeyHolder.reset();
    const order: string[] = [];
    const gates = new Map<string, () => void>();
    const api = stubApi((_p, body) => {
      const name = four.find((p) => p.uuid === (body as { machine: string }).machine)?.name ?? 'x';
      order.push(`post ${name}`);
      return new Promise((resolve, reject) => {
        gates.set(name, () => (name === 'c' ? reject(new Error('cannot reach c')) : resolve(page(name))));
      });
    });
    const promise = fetchRemoteRequests(api, { selfUuid: SELF, peers: four.slice(0, 3), passphrase: PASSPHRASE, now: NOW, onSigned: () => order.push('signed') });
    await vi.waitFor(() => expect(gates.size).toBe(3), { timeout: 60_000 });
    expect(order).toEqual(['signed', 'post a', 'post b', 'post c']);
    // Answered in the reverse order: the result order is still the order of the peer list.
    gates.get('c')?.();
    gates.get('b')?.();
    gates.get('a')?.();
    const out = await promise;
    expect(out.map((o) => [o.peer.name, o.ok])).toEqual([['a', true], ['b', true], ['c', false]]);
    expect(out[2]).toMatchObject({ message: 'cannot reach c' });
    adminKeyHolder.reset();
  }, 120_000);
});

describe('peekRemoteRequests (requests-peek: no key, no passphrase, nothing signed)', () => {
  it('posts only {machine, limit} to /requests/peek, one per peer, and reads no key file', async () => {
    const api = stubApi((_p, body) => page((body as { machine: string }).machine === THINK ? 'thinkcentre' : 'laptop'));
    const out = await peekRemoteRequests(api, { peers });
    expect(out.map((o) => [o.peer.name, o.ok])).toEqual([['thinkcentre', true], ['laptop', true]]);
    expect(api.sent.map((s) => `${s.method} ${s.path}`)).toEqual(['POST /requests/peek', 'POST /requests/peek']);
    expect(api.sent.map((s) => s.body)).toEqual([
      { machine: THINK, limit: 50 },
      { machine: LAPTOP, limit: 50 },
    ]);
    expect(api.elevated).toBe(0);
  });

  it('a peer that refuses is reported with its own message and the others are still loaded', async () => {
    const api = stubApi((_p, body) => {
      if ((body as { machine: string }).machine === THINK) throw new Error('thinkcentre does not list you as a recipient: add this machine with `machine admin notify-to <machines>`');
      return page('laptop');
    });
    const out = await peekRemoteRequests(api, { peers });
    expect(out[0]).toMatchObject({ ok: false, message: expect.stringMatching(/notify-to/) });
    expect(out[1]).toMatchObject({ ok: true });
  });

  it('refuses an answer that is not a requests page, naming the fix', async () => {
    const out = await peekRemoteRequests(stubApi(() => ({ nope: 1 })), { peers: [first] });
    expect(out[0]).toMatchObject({ ok: false, message: expect.stringMatching(/unexpected answer.*update the machine module/s) });
  });

  it('no peer to ask is an error that says so', async () => {
    await expect(peekRemoteRequests(stubApi(() => page('x')), { peers: [] })).rejects.toThrow(/no other trusted machine/);
  });
});


describe('with the signer extension (signOnlyWithExtension ON)', () => {
  resetExtensionRouteAfterEach();

  const withIdentity = (api: ReturnType<typeof stubApi>) => {
    const get = api.get.bind(api);
    api.get = async (path: string) =>
      path.startsWith('/allow/') ? { ok: true, target: { uuid: SELF, name: 'desktop' }, toSelf: true, delivery: 'install', current: null, adminKeyId: keyId(admin.publicKey), adminPublicKey: admin.publicKey } : get(path);
    return api;
  };

  it('a person-started pull signs one requests-list per peer through the extension: N peers = ONE popup (sign-many), no key file read', async () => {
    const fake = await extensionFor(admin);
    const api = withIdentity(stubApi((_p, body) => page((body as { machine: string }).machine === THINK ? 'thinkcentre' : 'laptop')));
    const out = await fetchRemoteRequests(api, { selfUuid: SELF, peers, passphrase: null, now: NOW });
    expect(out.map((o) => o.ok)).toEqual([true, true]);
    expect(fake.shown).toHaveLength(1);
    expect(fake.shown[0]?.domain).toBe('sign-many');
    expect((fake.received.filter((m) => (m as { type: string }).type === 'sign-many')[0] as { items: Array<{ domain: string }> }).items.map((i) => i.domain)).toEqual(['machine/requests-list/v1', 'machine/requests-list/v1']);
    expect(api.sent.some((s) => s.path === '/admin-key')).toBe(false);
    assertNoPassphraseSent(fake);
  });

  it('the timer never signs on this route (no click-free grant, spec section 17 Q6): loud, no popup', async () => {
    const fake = await extensionFor(admin);
    const api = withIdentity(stubApi(() => page('thinkcentre')));
    await expect(fetchRemoteRequests(api, { selfUuid: SELF, peers, passphrase: null, now: NOW, automatic: true })).rejects.toThrow(/timer asked for a signed pull/);
    expect(fake.shown).toEqual([]);
  });
});

describe('the answer of each peer, and the deadline per peer', () => {
  it('peek: onPeerDone gets the peer AND its outcome as soon as that peer answered, before the others', async () => {
    let release: (v: unknown) => void = () => undefined;
    const slow = new Promise((resolve) => { release = resolve; });
    const api = stubApi((_p, body) => ((body as { machine: string }).machine === LAPTOP ? slow : page('thinkcentre')));
    const done: Array<{ name: string; ok: boolean }> = [];
    const all = peekRemoteRequests(api, { peers, onPeerDone: (peer, outcome) => done.push({ name: peer.name, ok: outcome.ok }) });
    await vi.waitFor(() => expect(done).toEqual([{ name: 'thinkcentre', ok: true }]));
    release(page('laptop'));
    await all;
    expect(done.map((d) => d.name)).toEqual(['thinkcentre', 'laptop']);
  });

  it('peek: a peer that does not answer within the deadline is ITS failure (cause and fix), the others are kept', async () => {
    const api = stubApi((_p, body) => ((body as { machine: string }).machine === LAPTOP ? new Promise(() => undefined) : page('thinkcentre')));
    const out = await peekRemoteRequests(api, { peers, deadlineMs: 20 });
    expect(out[0]).toMatchObject({ ok: true });
    expect(out[1]).toMatchObject({ ok: false });
    expect((out[1] as { message: string }).message).toMatch(/^no answer within \d+ s: .*laptop.*PIN.*Refresh/);
    expect(reachedBackend(out[1] as RemoteOutcome)).toBe(false);
  });

  it('reachedBackend: an answer of the backend (even a peer failure) proves the PIN was given; a PIN refusal does not', () => {
    const p = { uuid: THINK, name: 'thinkcentre' };
    expect(reachedBackend({ peer: p, ok: false, message: 'cannot reach thinkcentre: no answer' })).toBe(true);
    expect(reachedBackend({ peer: p, ok: false, message: 'Sensitive action cancelled: PIN not entered' })).toBe(false);
  });
});
