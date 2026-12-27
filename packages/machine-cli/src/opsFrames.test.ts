import { randomBytes } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OP_STATUS_MAX_IDS, buildReads, generateSigningKeyPair, generationName, newPolicyRead, readsFromFetched, signPolicyRead, verifyFetchedBase, verifyFetchedOps, type Json, type PolicyReadAnswer } from '@wadeck-app/machine-core';
import { connectToPeer } from '@wadeck-app/machine-transport';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readMachine } from './identity.js';
import { installPolicy } from './network.js';
import { askOpStatus } from './opStatusRemote.js';
import { makeOpStatusDeps } from './opStatusView.js';
import { startPeerListener, type PeerServiceDeps } from './peerService.js';
import { readPolicyWithOps } from './policyReadRemote.js';
import { makePolicyReadDeps } from './policyReadView.js';
import { admitOpToStore, nodeStoreCtx } from './policyStore.js';
import { NOW, entry, makeStoreFixture, rm, type StoreFixture } from './policyStoreFixture.js';

// Package 5 over a real peer channel and the REAL store of a target on disk: the extended `policy-read` (restrictions, paging, reset token) and `op-status`.

const A = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const closers: Array<() => void> = [];
let fx: StoreFixture;
beforeEach(() => {
  fx = makeStoreFixture();
});
afterEach(() => {
  while (closers.length > 0) closers.pop()?.();
  rmSync(fx.dir, { recursive: true, force: true });
});

const ctx = () => nodeStoreCtx(fx.dir, NOW);
const long = (n: number): string => `cmd-${String(n)}-${'x'.repeat(1500)}`;
const idOf = (n: number): string => String(n).padStart(22, '0');

function setup(): void {
  installPolicy(fx.dir, fx.policy(1, [entry('a')]), { now: NOW });
  installPolicy(fx.dir, fx.policy(2, [entry('a')]), { now: NOW });
}
/** Admits `count` ops of about 4 KiB each (the first one enters store mode). */
function admit(count: number): string[] {
  const ids: string[] = [];
  for (let i = 1; i <= count; i++) {
    const op = fx.op([rm(long(i))], { id: idOf(i) });
    expect(admitOpToStore(ctx(), op)).toMatchObject({ status: 'admitted' });
    ids.push(op.body.id);
  }
  return ids;
}

async function world(over: { maxFrameBytes?: number; noReadOps?: boolean; noOpStatus?: boolean } = {}) {
  const a = generateSigningKeyPair();
  const secret = randomBytes(32);
  const self = readMachine(fx.dir);
  const audit: Array<Record<string, Json>> = [];
  const readDeps = makePolicyReadDeps(fx.dir, () => undefined);
  const deps: PeerServiceDeps = {
    self,
    directory: { lookup: (key) => (key === a.publicKey ? { peerId: A, name: 'a', pairSecret: secret } : undefined) },
    policy: () => undefined,
    usage: { count: () => 0, record: () => undefined },
    audit: { write: (e) => void audit.push(e) },
    now: () => Math.floor(Date.now() / 1000),
    run: async () => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false, truncated: false, outputNotUtf8: false, durationMs: 1 }),
    onProblem: () => undefined,
    policyRead: over.noReadOps === true ? { adminPublicKey: readDeps.adminPublicKey, read: readDeps.read } : readDeps,
    ...(over.noOpStatus === true ? {} : { opStatus: makeOpStatusDeps(fx.dir) }),
    ...(over.maxFrameBytes === undefined ? {} : { maxFrameBytes: over.maxFrameBytes }),
  };
  const listener = await startPeerListener(deps, { host: '127.0.0.1', port: 0 });
  closers.push(() => listener.close());
  const open = async () => {
    const s = await connectToPeer({ identity: a, host: '127.0.0.1', port: listener.port, expectedPeerPublicKey: self.identity.publicKey, pairSecret: secret });
    closers.push(() => s.close());
    return s;
  };
  const read = async () => readPolicyWithOps(await open(), { adminPrivateKeyPkcs8: fx.adminPrivateKeyPkcs8, source: A, target: self.uuid, now: Math.floor(Date.now() / 1000) });
  const fetchCtx = { adminPublicKey: fx.adminPublicKey, targetUuid: self.uuid, targetName: 'target' };
  return { open, read, audit, fetchCtx, self };
}

describe('extended policy-read over a real channel', () => {
  it('an old-layout target: one page, the base verifies, no restriction, level 1, generation 0', async () => {
    setup();
    const w = await world();
    const r = await w.read();
    if (!r.ok) {
      throw new Error(r.message);
    }
    expect(r.pages).toHaveLength(1);
    expect(verifyFetchedBase(r.pages[0] as PolicyReadAnswer, { ...w.fetchCtx, now: NOW })).toMatchObject({ ok: true, version: 2 });
    expect(verifyFetchedOps(r.pages, w.fetchCtx)).toMatchObject({ ok: true, state: 'old-layout', opsLevel: 1, gen: 0, retained: [] });
  });

  it('a store with several large ops is paged by the frame cap, every op arrives once, verified', async () => {
    setup();
    const ids = admit(5);
    const w = await world({ maxFrameBytes: 1024 + 16_000 });
    const r = await w.read();
    if (!r.ok) {
      throw new Error(r.message);
    }
    expect(r.pages.length).toBeGreaterThan(1);
    expect(r.pages.map((p) => p.document !== undefined)).toEqual(r.pages.map((_, i) => i === 0));
    const fetched = verifyFetchedOps(r.pages, w.fetchCtx);
    if (!fetched.ok) {
      throw new Error(fetched.message);
    }
    expect(fetched.retained.map((o) => o.body.id)).toEqual(ids);
    expect(fetched).toMatchObject({ state: 'ok', gen: 5 });
  });

  it('read, name the ops in a whole policy, install it, and the target reports them lifted', async () => {
    setup();
    const ids = admit(3);
    const w = await world();
    const r = await w.read();
    if (!r.ok) {
      throw new Error(r.message);
    }
    const fetched = verifyFetchedOps(r.pages, w.fetchCtx);
    if (!fetched.ok) {
      throw new Error(fetched.message);
    }
    const built = readsFromFetched(fetched);
    installPolicy(fx.dir, fx.policy(3, [entry('a')], { reads: built?.reads }), { now: NOW });
    const status = await askOpStatus(await w.open(), ids);
    if (!status.ok) {
      throw new Error(status.message);
    }
    expect(status.answer.results.map((e) => e.state)).toEqual(['lifted', 'lifted', 'lifted']);
    expect(status.answer).toMatchObject({ store: 'ok', retainedCount: 0, opsLevel: 1 });
  });

  it('a damaged store: answered, not refused: cause, floor and the reset token; verifyFetchedBase refuses to build on it', async () => {
    setup();
    admit(1);
    writeFileSync(join(fx.dir, generationName(1)), '{ torn');
    const w = await world();
    const r = await w.read();
    if (!r.ok) {
      throw new Error(r.message);
    }
    const page = r.pages[0] as PolicyReadAnswer;
    expect(page.ops).toMatchObject({ state: 'damaged', floor: 2, reset: { resetBase: 2 } });
    expect(page.document).toBeUndefined();
    expect(verifyFetchedBase(page, { ...w.fetchCtx, now: NOW })).toMatchObject({ ok: false, reason: 'store-unusable' });
    expect(verifyFetchedOps(r.pages, w.fetchCtx)).toMatchObject({ ok: false, reason: 'ops-inconsistent' });
  });

  it('the audit line of a v2 read says so and carries the cursor, never an op', async () => {
    setup();
    admit(1);
    const w = await world();
    await w.read();
    expect(w.audit.find((e) => e['event'] === 'policy-read')).toMatchObject({ ops: true, cursor: 0 });
    expect(JSON.stringify(w.audit)).not.toContain('cmd-1');
  });

  it('a target that does not serve the restrictions read refuses a v2 request with the fix', async () => {
    setup();
    const w = await world({ noReadOps: true });
    const r = await w.read();
    expect(r).toMatchObject({ ok: false, reason: 'ops-read-unavailable' });
    expect(r.ok ? '' : r.message).toMatch(/machine cli update/);
  });

  it('a cursor beyond the list is refused with the sizes', async () => {
    setup();
    admit(1);
    const w = await world();
    const s = await w.open();
    s.send({ type: 'policy-read', request: signPolicyRead(newPolicyRead({ source: A, target: w.self.uuid, now: Math.floor(Date.now() / 1000), ops: { cursor: 9 } }), fx.adminPrivateKeyPkcs8) });
    expect(await s.next()).toMatchObject({ type: 'refused', reason: 'policy-store-inconsistent', message: expect.stringMatching(/cursor 9.*1 retained/) });
  });

  it('a plain v1 read of a store target is unchanged: no restriction section, the older admin parses it', async () => {
    setup();
    admit(1);
    const w = await world();
    const s = await w.open();
    s.send({ type: 'policy-read', request: signPolicyRead(newPolicyRead({ source: A, target: w.self.uuid, now: Math.floor(Date.now() / 1000) }), fx.adminPrivateKeyPkcs8) });
    const answer = (await s.next()) as Record<string, unknown>;
    expect(answer).toMatchObject({ type: 'policy-read', version: 2 });
    expect(answer).not.toHaveProperty('ops');
  });
});

describe('op-status over a real channel', () => {
  it('answers admitted, deferred and unknown in the order asked, with the clock and the level', async () => {
    setup();
    const [first] = admit(1) as [string];
    const held = fx.op([rm('held')], { id: idOf(8) });
    expect(admitOpToStore({ ...ctx(), caps: { hard: 1 } }, held)).toMatchObject({ status: 'deferred', reason: 'store-full' });
    const w = await world();
    const unknown = idOf(99);
    const r = await askOpStatus(await w.open(), [unknown, held.body.id, first]);
    if (!r.ok) {
      throw new Error(r.message);
    }
    expect(r.answer.results).toEqual([
      { id: unknown, state: 'unknown' },
      { id: held.body.id, state: 'deferred:store-full' },
      { id: first, state: 'admitted' },
    ]);
    expect(r.answer).toMatchObject({ opsLevel: 1, store: 'ok', retainedCount: 1 });
    expect(Math.abs(r.answer.now - Math.floor(Date.now() / 1000))).toBeLessThan(5);
  });

  it('an old-layout target answers unknown and says why', async () => {
    setup();
    const w = await world();
    const r = await askOpStatus(await w.open(), [idOf(1)]);
    if (!r.ok) {
      throw new Error(r.message);
    }
    expect(r.answer).toMatchObject({ store: 'old-layout', retainedCount: 0, results: [{ id: idOf(1), state: 'unknown' }] });
  });

  it('a damaged store answers unknown and store damaged', async () => {
    setup();
    admit(1);
    writeFileSync(join(fx.dir, generationName(1)), '{ torn');
    const w = await world();
    const r = await askOpStatus(await w.open(), [idOf(1)]);
    if (!r.ok) {
      throw new Error(r.message);
    }
    expect(r.answer).toMatchObject({ store: 'damaged', results: [{ id: idOf(1), state: 'unknown' }] });
  });

  it('is an unknown message on a build without it: peer-too-old with the fix', async () => {
    setup();
    const w = await world({ noOpStatus: true });
    const r = await askOpStatus(await w.open(), [idOf(1)]);
    expect(r).toMatchObject({ ok: false, reason: 'peer-too-old' });
    expect(r.ok ? '' : r.message).toMatch(/machine cli update.*whole policy/);
  });

  it('refuses a malformed question with the field named, and logs the count of ids, never the ids', async () => {
    setup();
    const w = await world();
    const s = await w.open();
    s.send({ type: 'op-status', id: '5e5d1e2f-3a4b-4c6d-8e7f-abcdef012345', ids: ['short'] });
    expect(await s.next()).toMatchObject({ type: 'refused', reason: 'bad-op-status' });
    const ok = await askOpStatus(await w.open(), [idOf(1), idOf(2)]);
    expect(ok.ok).toBe(true);
    const line = w.audit.find((e) => e['event'] === 'op-status');
    expect(line).toMatchObject({ count: 2 });
    expect(JSON.stringify(w.audit)).not.toContain(idOf(1));
  });

  it('refuses a replayed question and an oversized one is refused by the client before it is sent', async () => {
    setup();
    const w = await world();
    const s = await w.open();
    const frame = { type: 'op-status', id: '5e5d1e2f-3a4b-4c6d-8e7f-abcdef012345', ids: [idOf(1)] };
    s.send(frame);
    expect(await s.next()).toMatchObject({ type: 'op-status' });
    s.send(frame);
    expect(await s.next()).toMatchObject({ type: 'refused', reason: expect.stringMatching(/replay/) });
    await expect(askOpStatus(await w.open(), Array.from({ length: OP_STATUS_MAX_IDS + 1 }, (_, i) => idOf(i)))).rejects.toThrow(/at most 64/);
  });

  it('never grants anything: the answer holds no command, entry or text of an op', async () => {
    setup();
    admit(1);
    const w = await world();
    const r = await askOpStatus(await w.open(), [idOf(1)]);
    expect(JSON.stringify(r)).not.toContain('cmd-1');
  });
});

describe('reads built from a read stay the only source', () => {
  it('buildReads on ops not in the store is refused by the target at install (reads-unknown)', () => {
    setup();
    admit(1);
    const stranger = fx.op([rm('zzz')], { id: idOf(77) });
    expect(() => installPolicy(fx.dir, fx.policy(3, [entry('a')], { reads: buildReads({ retained: [stranger] })?.reads }), { now: NOW })).toThrow(/reads-unknown/);
  });
});
