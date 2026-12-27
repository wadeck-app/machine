import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  allowSetDigest,
  applyPolicy,
  generateSigningKeyPair,
  keyId,
  manifestToWire,
  newAllowSetRequest,
  newAllowSetWithdraw,
  newRequest,
  parseManifest,
  signAllowSetRequest,
  signAllowSetWithdraw,
  signPolicy,
  signRequest,
  type Json,
  type Manifest,
  type PolicyBody,
  type PolicyEntry,
} from '@wadeck-app/machine-core';
import { connectToPeer, type PeerSession } from '@wadeck-app/machine-transport';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryAllowSets, makeAllowSetStore, type AllowSetStore } from './allowSetsStore.js';
import { startPeerListener, type PeerServiceDeps } from './peerService.js';
import type { AllowSetSummary, RequestNotifier } from './requestNotifier.js';

// `allow-set-request`, `allow-set-withdraw` on the TARGET (allow-set-request.md, slice 1): the set is stored, answered, told once to the notice recipients,
// and grants NOTHING. Everything the caller sends is untrusted input.

const A = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const B = '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
const C = '2c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
const SHELL = 'sh';

const closers: Array<() => void> = [];
const dirs: string[] = [];
afterEach(() => {
  while (closers.length > 0) closers.pop()?.();
  while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

const manifestOf = (entries: unknown[] = [{ id: 'flow-status', text: 'flow status' }, { id: 'flow-show', text: 'flow show <flowId:name> --json' }], over: Record<string, unknown> = {}): Manifest => {
  const r = parseManifest(JSON.stringify({ v: 1, name: 'task remote', entries, ...over }), SHELL);
  if (!r.ok) {
    throw new Error(r.errors.map((problem) => problem.message).join('|'));
  }
  return r.manifest;
};

async function world(over: { allowSets?: boolean; store?: AllowSetStore; notifier?: boolean; now?: { value: number }; defaults?: PolicyEntry[] } = {}) {
  const admin = generateSigningKeyPair();
  const a = generateSigningKeyPair();
  const c = generateSigningKeyPair();
  const b = generateSigningKeyPair();
  const secret = randomBytes(32);
  const audit: Array<Record<string, Json>> = [];
  const problems: string[] = [];
  const runs: unknown[] = [];
  const told: AllowSetSummary[] = [];
  const now = over.now ?? { value: 1_800_000_000 };
  const body: PolicyBody = { v: (over.defaults ?? []).some((e) => e.template !== undefined || e.limits !== undefined) ? 2 : 1, target: B, version: 1, baseVersion: 0, adminKeyId: keyId(admin.publicKey), issuedAt: now.value, notBefore: now.value - 10, notAfter: now.value + 100_000, defaults: over.defaults ?? [{ shell: SHELL, command: 'echo listed' }], peers: {} };
  const applied = applyPolicy({ version: 0, highestSeen: 0 }, signPolicy(body, admin.privateKeyPkcs8), { adminPublicKey: admin.publicKey, now: now.value, targetUuid: B });
  if (!applied.ok) {
    throw new Error(applied.message);
  }
  const policy = applied.body;
  const before = JSON.stringify(policy);
  const store = over.store ?? createMemoryAllowSets();
  const notifier: RequestNotifier = { held: () => undefined, refused: () => undefined, ended: () => undefined, whenIdle: async () => undefined, close: () => undefined, allowSet: (s) => void told.push(s) };
  const deps: PeerServiceDeps = {
    self: { uuid: B, name: 'b', createdAt: '', identity: b },
    directory: {
      lookup: (key) => (key === a.publicKey ? { peerId: A, name: 'caller-a', pairSecret: secret } : key === c.publicKey ? { peerId: C, name: 'caller-c', pairSecret: secret } : undefined),
    },
    policy: () => policy,
    usage: { count: () => 0, record: () => undefined },
    audit: { write: (e) => void audit.push(e) },
    now: () => now.value,
    run: async (o) => {
      runs.push(o);
      return { exitCode: 0, stdout: '', stderr: '', timedOut: false, truncated: false, outputNotUtf8: false, durationMs: 1 };
    },
    onProblem: (m) => void problems.push(m),
    ...(over.allowSets === false ? {} : { allowSets: { store } }),
    ...(over.notifier === false ? {} : { notifier }),
  };
  const listener = await startPeerListener(deps, { host: '127.0.0.1', port: 0 });
  closers.push(() => listener.close());
  const connectAs = async (key: typeof a): Promise<PeerSession> => {
    const s = await connectToPeer({ identity: key, host: '127.0.0.1', port: listener.port, expectedPeerPublicKey: b.publicKey, pairSecret: secret });
    closers.push(() => s.close());
    return s;
  };
  const exchangeAs = async (key: typeof a, frame: unknown): Promise<any> => {
    const s = await connectAs(key);
    s.send(frame);
    return await s.next();
  };
  const request = (key: typeof a, source: string, m: Manifest, o: { mode?: 'submit' | 'status'; ttl?: number; why?: string; target?: string } = {}) => ({
    type: 'allow-set-request',
    request: signAllowSetRequest(newAllowSetRequest({ source, target: o.target ?? B, mode: o.mode ?? 'submit', ttl: o.ttl ?? 3600, manifest: m, ...(o.why !== undefined ? { why: o.why } : {}), now: now.value }), key.privateKeyPkcs8),
  });
  return { a, c, b, store, sets: () => store.transact((d) => ({ data: d, changed: false, result: d })), audit, problems, runs, told, now, policy, before, exchange: (f: unknown) => exchangeAs(a, f), exchangeAs, connectAs, request };
}

describe('allow-set-request on the target', () => {
  it('stores the set, answers allow-set-ack with the state of every entry, audits it and tells the notice recipients ONCE', async () => {
    const w = await world();
    const ack = await w.exchange(w.request(w.a, A, manifestOf(), { why: 'for the flow tool' }));
    expect(ack).toMatchObject({ type: 'allow-set-ack', state: 'open', created: true, name: 'task remote', digest: allowSetDigest(manifestOf()) });
    expect(ack.entries).toEqual([{ index: 1, state: 'waiting' }, { index: 2, state: 'waiting' }]);
    expect(w.sets().sets).toHaveLength(1);
    expect(w.sets().sets[0]).toMatchObject({ peer: A, peerName: 'caller-a', why: 'for the flow tool' });
    expect(w.audit.find((e) => e.event === 'allow-set-requested')).toMatchObject({ source: A, setId: ack.setId, count: 2, name: 'task remote' });
    expect(w.told).toHaveLength(1);
    expect(w.told[0]).toMatchObject({ id: ack.setId, count: 2, peer: A, peerName: 'caller-a', name: 'task remote' });
  });

  it('the same manifest again is the same set: nothing stored twice, nobody told twice', async () => {
    const w = await world();
    const first = await w.exchange(w.request(w.a, A, manifestOf()));
    const again = await w.exchange(w.request(w.a, A, manifestOf()));
    expect(again.created).toBe(false);
    expect(again.setId).toBe(first.setId);
    expect(w.sets().sets).toHaveLength(1);
    expect(w.told).toHaveLength(1);
  });

  it('a replay of the very same signed frame is refused', async () => {
    const w = await world();
    const frame = w.request(w.a, A, manifestOf());
    expect((await w.exchange(frame)).type).toBe('allow-set-ack');
    const again = await w.exchange(frame);
    expect(again).toMatchObject({ type: 'refused', reason: 'replay' });
    expect(w.sets().sets).toHaveLength(1);
  });

  it('--status answers from the store and never creates a set, never tells anyone', async () => {
    const w = await world();
    const none = await w.exchange(w.request(w.a, A, manifestOf(), { mode: 'status' }));
    expect(none).toMatchObject({ type: 'refused', reason: 'unknown-set' });
    expect(w.sets().sets).toHaveLength(0);
    const first = await w.exchange(w.request(w.a, A, manifestOf()));
    const status = await w.exchange(w.request(w.a, A, manifestOf(), { mode: 'status' }));
    expect(status).toMatchObject({ type: 'allow-set-ack', created: false, setId: first.setId });
    expect(w.told).toHaveLength(1);
  });

  it('the state of an entry follows the policy in force, not a stored promise', async () => {
    const w = await world();
    const ack = await w.exchange(w.request(w.a, A, manifestOf([{ id: 'listed', text: 'echo listed' }, { id: 'other', text: 'flow status' }])));
    expect(ack.entries.map((e: { state: string }) => e.state)).toEqual(['already-allowed', 'waiting']);
    expect(ack.state).toBe('partial');
  });

  it('an entry covered by a typed entry of the signed policy reads already-allowed on the submit and on every --status; a set of such entries stores nothing', async () => {
    const w = await world({ defaults: [{ shell: SHELL, template: 'flow show <flowId:name> --json' }, { shell: SHELL, command: 'echo listed' }] });
    const mixed = manifestOf([{ id: 'show', text: 'flow show abc --json' }, { id: 'listed', text: 'echo listed' }, { id: 'new', text: 'flow list' }]);
    const sent = await w.exchange(w.request(w.a, A, mixed));
    expect(sent.entries.map((e: { state: string }) => e.state)).toEqual(['already-allowed', 'already-allowed', 'waiting']);
    const status = await w.exchange(w.request(w.a, A, mixed, { mode: 'status' }));
    expect(status.entries.map((e: { state: string }) => e.state)).toEqual(['already-allowed', 'already-allowed', 'waiting']);
    const none = await w.exchange(w.request(w.a, A, manifestOf([{ id: 'show', text: 'flow show abc --json' }, { id: 'listed', text: 'echo listed' }])));
    expect(none).toMatchObject({ type: 'allow-set-ack', state: 'granted', created: false });
    expect(none.setId).toBeUndefined();
    expect(none.entries.map((e: { state: string }) => e.state)).toEqual(['already-allowed', 'already-allowed']);
    expect(w.sets().sets).toHaveLength(1);
    expect(w.told).toHaveLength(1);
  });

  it('an expired entry reads renew-needed and another input rule reads different, with the note, through the real handler', async () => {
    const w = await world({ defaults: [{ shell: SHELL, command: 'flow old', limits: { expiresAt: 1_800_000_000 - 5 } }, { shell: SHELL, command: 'flow in' }] });
    const ack = await w.exchange(w.request(w.a, A, manifestOf([{ id: 'old', text: 'flow old' }, { id: 'in', text: 'flow in', stdin: { format: 'json', chars: ['letters'], max: '8k' } }])));
    expect(ack.entries[0]).toMatchObject({ state: 'renew-needed', note: expect.stringMatching(/expired/) });
    expect(ack.entries[1]).toMatchObject({ state: 'different', note: expect.stringMatching(/no stdin.*stdin: json/) });
  });

  it('refuses a request that claims another source, another target, a bad signature or an expired date', async () => {
    const w = await world();
    expect(await w.exchange(w.request(w.a, C, manifestOf()))).toMatchObject({ type: 'refused', reason: 'source-mismatch' });
    expect(await w.exchange(w.request(w.a, A, manifestOf(), { target: C }))).toMatchObject({ type: 'refused', reason: 'wrong-target' });
    expect(await w.exchange(w.request(w.c, A, manifestOf()))).toMatchObject({ type: 'refused', reason: 'bad-signature' });
    w.now.value += 1000;
    const stale = w.request(w.a, A, manifestOf());
    w.now.value += 1000;
    expect(await w.exchange(stale)).toMatchObject({ type: 'refused', reason: 'expired' });
    expect(w.sets().sets).toHaveLength(0);
    expect(w.told).toHaveLength(0);
  });

  it('a request issued before this daemon started is refused (the replay cache is memory only)', async () => {
    const w = await world();
    const old = signAllowSetRequest(newAllowSetRequest({ source: A, target: B, mode: 'submit', ttl: 3600, manifest: manifestOf(), now: w.now.value - 5 }), w.a.privateKeyPkcs8);
    expect(await w.exchange({ type: 'allow-set-request', request: old })).toMatchObject({ type: 'refused', reason: 'predates-start' });
  });

  it('odd and oversize frames are refused with a reason, nothing is stored: unknown key, no request, a frame above the cap, a manifest with a free-text type', async () => {
    const w = await world();
    expect(await w.exchange({ type: 'allow-set-request' })).toMatchObject({ type: 'refused', reason: 'malformed' });
    expect(await w.exchange({ type: 'allow-set-request', request: 'x' })).toMatchObject({ type: 'refused', reason: 'malformed' });
    const signed = w.request(w.a, A, manifestOf()) as unknown as { type: string; request: { body: Record<string, unknown>; signature: string } };
    expect(await w.exchange({ ...signed, extra: 1 })).toMatchObject({ type: 'refused', reason: 'bad-allow-set' });
    const huge = { type: 'allow-set-request', request: { body: { junk: 'j'.repeat(200 * 1024) }, signature: 'x' } };
    expect(await w.exchange(huge)).toMatchObject({ type: 'refused', reason: 'allow-set-too-large' });
    const freeText = signAllowSetRequest({ ...newAllowSetRequest({ source: A, target: B, mode: 'submit', ttl: 3600, manifest: manifestOf(), now: w.now.value }), manifest: { v: 1, name: 'x', entries: [{ id: 'one', shell: 'sh', text: 'flow show <x:text>' }] } }, w.a.privateKeyPkcs8);
    expect(await w.exchange({ type: 'allow-set-request', request: freeText })).toMatchObject({ type: 'refused', reason: 'bad-manifest' });
    expect(w.sets().sets).toHaveLength(0);
  });

  it('a display string with control characters never reaches the store or the audit log', async () => {
    const w = await world();
    const forged = signAllowSetRequest({ ...newAllowSetRequest({ source: A, target: B, mode: 'submit', ttl: 3600, manifest: manifestOf(), now: w.now.value }), manifest: { v: 1, name: 'x\n{"event":"forged"}', entries: [{ id: 'one', shell: 'sh', text: 'flow status' }] } }, w.a.privateKeyPkcs8);
    expect(await w.exchange({ type: 'allow-set-request', request: forged })).toMatchObject({ type: 'refused', reason: 'bad-manifest' });
    expect(JSON.stringify(w.audit)).not.toContain('forged"}');
    expect(w.sets().sets).toHaveLength(0);
  });

  it('a hostile but valid name is data: it is stored and audited as a JSON string, not interpreted', async () => {
    const w = await world();
    const ack = await w.exchange(w.request(w.a, A, manifestOf([{ id: 'one', text: 'flow status', why: '$(id); `id`' }], { name: 'x"; rm -rf ~ #' })));
    expect(ack.type).toBe('allow-set-ack');
    expect(w.audit.find((e) => e.event === 'allow-set-requested')?.name).toBe('x"; rm -rf ~ #');
  });

  it('is rate limited per peer BEFORE any signature check: 30 per minute, the next one is refused rate-limited', async () => {
    const w = await world();
    for (let i = 0; i < 30; i++) {
      expect((await w.exchange({ type: 'allow-set-request', request: 'junk' })).reason).toBe('malformed');
    }
    expect(await w.exchange({ type: 'allow-set-request', request: 'junk' })).toMatchObject({ type: 'refused', reason: 'rate-limited' });
    expect(w.audit.filter((e) => e.event === 'allow-set-rate-limited')).toHaveLength(1);
    // another peer is not affected
    expect((await w.exchangeAs(w.c, { type: 'allow-set-request', request: 'junk' })).reason).toBe('malformed');
  });

  it('a set grants NOTHING: the policy is untouched and the same commands are still refused by authorize', async () => {
    const w = await world();
    await w.exchange(w.request(w.a, A, manifestOf()));
    expect(JSON.stringify(w.policy)).toBe(w.before);
    const answer = await w.exchange({ type: 'run', request: signRequest(newRequest({ source: A, target: B, shell: SHELL, command: 'flow status', now: w.now.value }), w.a.privateKeyPkcs8) });
    expect(answer).toMatchObject({ type: 'refused', reason: 'not-listed' });
    expect(w.runs).toHaveLength(0);
  });

  it('an older target (no allow-set support) answers unknown-message: the caller can say "update the target"', async () => {
    const w = await world({ allowSets: false });
    expect(await w.exchange(w.request(w.a, A, manifestOf()))).toMatchObject({ type: 'refused', reason: 'unknown-message' });
    const withdraw = { type: 'allow-set-withdraw', request: signAllowSetWithdraw(newAllowSetWithdraw({ source: A, target: B, setId: '0a4e28ba', now: w.now.value }), w.a.privateKeyPkcs8) };
    expect(await w.exchange(withdraw)).toMatchObject({ type: 'refused', reason: 'unknown-message' });
  });

  it('a damaged allow-sets.json is refused loudly with its name and the fix, and reported once', async () => {
    const broken: AllowSetStore = {
      transact: () => {
        throw new Error('allow-sets.json cannot be used (not valid JSON): Delete <configDir>/allow-sets.json');
      },
    };
    const w = await world({ store: broken });
    const answer = await w.exchange(w.request(w.a, A, manifestOf()));
    expect(answer).toMatchObject({ type: 'refused', reason: 'allow-sets-unavailable' });
    expect(answer.message).toMatch(/allow-sets\.json/);
    expect(w.problems.length).toBeGreaterThan(0);
  });

  it('the set survives a restart of the daemon (same file, a new service)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'machine-sets-restart-'));
    dirs.push(dir);
    const first = await world({ store: makeAllowSetStore(dir) });
    const ack = await first.exchange(first.request(first.a, A, manifestOf()));
    const second = await world({ store: makeAllowSetStore(dir) });
    const status = await second.exchange(second.request(second.a, A, manifestOf(), { mode: 'status' }));
    expect(status).toMatchObject({ type: 'allow-set-ack', setId: ack.setId, created: false });
  });

  it('a set ends expired after its ttl, nothing is granted by it, and the audit says so', async () => {
    const w = await world();
    const ack = await w.exchange(w.request(w.a, A, manifestOf(), { ttl: 600 }));
    w.now.value += 601;
    const status = await w.exchange(w.request(w.a, A, manifestOf(), { mode: 'status' }));
    expect(status).toMatchObject({ type: 'allow-set-ack', state: 'expired' });
    expect(status.entries.map((e: { state: string }) => e.state)).toEqual(['expired', 'expired']);
    expect(w.audit.find((e) => e.event === 'allow-set-ended')).toMatchObject({ setId: ack.setId, outcome: 'expired' });
  });
});

describe('allow-set-withdraw and the isolation between peers', () => {
  const withdrawFrame = (w: Awaited<ReturnType<typeof world>>, key: { privateKeyPkcs8: Uint8Array }, source: string, setId: string) => ({
    type: 'allow-set-withdraw',
    request: signAllowSetWithdraw(newAllowSetWithdraw({ source, target: B, setId, now: w.now.value }), key.privateKeyPkcs8),
  });

  it('the caller withdraws its own set: restricting, audited, the entries read withdrawn', async () => {
    const w = await world();
    const ack = await w.exchange(w.request(w.a, A, manifestOf()));
    const done = await w.exchange(withdrawFrame(w, w.a, A, ack.setId));
    expect(done).toMatchObject({ type: 'allow-set-ack', state: 'withdrawn', setId: ack.setId });
    expect(done.entries.map((e: { state: string }) => e.state)).toEqual(['withdrawn', 'withdrawn']);
    expect(w.audit.find((e) => e.event === 'allow-set-ended')).toMatchObject({ setId: ack.setId, outcome: 'withdrawn' });
    // idempotent
    expect(await w.exchange(withdrawFrame(w, w.a, A, ack.setId))).toMatchObject({ type: 'allow-set-ack', state: 'withdrawn' });
  });

  it('another peer cannot withdraw it, cannot read it with the same manifest, and is told exactly what it is told for a set that does not exist', async () => {
    const w = await world();
    const ack = await w.exchange(w.request(w.a, A, manifestOf()));
    const theirs = await w.exchangeAs(w.c, withdrawFrame(w, w.c, C, ack.setId));
    const missing = await w.exchangeAs(w.c, withdrawFrame(w, w.c, C, '9a4e28ba-2fa1-4d3b-a3f4-0123456789ab'));
    expect(theirs).toMatchObject({ type: 'refused', reason: 'unknown-set' });
    expect(missing).toMatchObject({ type: 'refused', reason: 'unknown-set' });
    expect(String(theirs.message).replace(/[0-9a-f-]{36}/, 'ID')).toBe(String(missing.message).replace(/[0-9a-f-]{36}/, 'ID'));
    expect(await w.exchangeAs(w.c, w.request(w.c, C, manifestOf(), { mode: 'status' }))).toMatchObject({ type: 'refused', reason: 'unknown-set' });
    expect(w.sets().sets[0]?.closed).toBeUndefined();
  });

  it('a withdraw signed by another key, for another target, or with a forged source is refused', async () => {
    const w = await world();
    const ack = await w.exchange(w.request(w.a, A, manifestOf()));
    expect(await w.exchange(withdrawFrame(w, w.c, A, ack.setId))).toMatchObject({ type: 'refused', reason: 'bad-signature' });
    expect(await w.exchange(withdrawFrame(w, w.a, C, ack.setId))).toMatchObject({ type: 'refused', reason: 'source-mismatch' });
    expect(w.sets().sets[0]?.closed).toBeUndefined();
  });

  it('the digest of the stored set is computed by the target from the manifest, not taken from the caller', async () => {
    const w = await world();
    const m = manifestOf();
    await w.exchange(w.request(w.a, A, m));
    expect(w.sets().sets[0]?.digest).toBe(allowSetDigest(m));
    expect(w.sets().sets[0]?.manifest).toEqual(manifestToWire(m));
  });
});
