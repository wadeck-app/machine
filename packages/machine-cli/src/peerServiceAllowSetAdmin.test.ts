import { randomBytes } from 'node:crypto';
import {
  type MachineEvent,
  applyPolicy,
  buildAllowSetResolve,
  generateSigningKeyPair,
  keyId,
  newAllowSetRequest,
  newRequestsList,
  parseManifest,
  parseRequestsListAnswer,
  signAllowSetRequest,
  signPolicy,
  signRequestsList,
  type Json,
  type Manifest,
  type PolicyBody,
} from '@wadeck-app/machine-core';
import { connectToPeer, type PeerSession } from '@wadeck-app/machine-transport';
import { afterEach, describe, expect, it } from 'vitest';
import { expectDeclaredPayload } from './machineEventsCheck.testUtil.js';
import { createMemoryAllowSets, type AllowSetStore } from './allowSetsStore.js';
import { startPeerListener, type PeerServiceDeps } from './peerService.js';

// The admin side of the sets on the TARGET (allow-set-request.md, slice 2): `requests-list` carries the sets, `allow-set-resolve` restricts them (declined entries,
// Deny with a reason). Nothing here grants a right: the policy of the target is never written, and a resolve only comes from a notice recipient.

const A = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const B = '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
const C = '2c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
const D = '3d5d1e2f-3a4b-4c6d-8e7f-abcdef012345';

const closers: Array<() => void> = [];
afterEach(() => {
  while (closers.length > 0) closers.pop()?.();
});

const manifestOf = (): Manifest => {
  const r = parseManifest(JSON.stringify({ v: 1, name: 'task remote', tool: 'task 1', entries: [{ id: 'flow-status', shell: 'sh', text: 'flow status' }, { id: 'flow-list', shell: 'sh', text: 'flow list' }, { id: 'flow-show', shell: 'sh', text: 'flow show <flowId:name> --json' }] }), 'sh');
  if (!r.ok) {
    throw new Error(r.errors.map((problem) => problem.message).join('|'));
  }
  return r.manifest;
};

async function world(over: { recipients?: string[] | undefined | 'none'; store?: AllowSetStore; failAudit?: string; allowSets?: boolean } = {}) {
  const admin = generateSigningKeyPair();
  const caller = generateSigningKeyPair();
  const adminMachine = generateSigningKeyPair();
  const stranger = generateSigningKeyPair();
  const target = generateSigningKeyPair();
  const secret = randomBytes(32);
  const audit: Array<Record<string, Json>> = [];
  const problems: string[] = [];
  const now = { value: 1_800_000_000 };
  const body: PolicyBody = { v: 1, target: B, version: 1, baseVersion: 0, adminKeyId: keyId(admin.publicKey), issuedAt: now.value, notBefore: now.value - 10, notAfter: now.value + 100_000, defaults: [{ shell: 'sh', command: 'echo listed' }], peers: {} };
  const applied = applyPolicy({ version: 0, highestSeen: 0 }, signPolicy(body, admin.privateKeyPkcs8), { adminPublicKey: admin.publicKey, now: now.value, targetUuid: B });
  if (!applied.ok) {
    throw new Error(applied.message);
  }
  const policy = applied.body;
  const policyBefore = JSON.stringify(policy);
  const store = over.store ?? createMemoryAllowSets();
  const events: MachineEvent[] = [];
  const recipients = over.recipients === 'none' ? undefined : (over.recipients ?? [C]);
  const deps: PeerServiceDeps = {
    self: { uuid: B, name: 'target', createdAt: '', identity: target },
    directory: {
      lookup: (key) => (key === caller.publicKey ? { peerId: A, name: 'caller-a', pairSecret: secret } : key === adminMachine.publicKey ? { peerId: C, name: 'laptop', pairSecret: secret } : key === stranger.publicKey ? { peerId: D, name: 'stranger', pairSecret: secret } : undefined),
    },
    policy: () => policy,
    usage: { count: () => 0, record: () => undefined },
    audit: {
      write: (e) => {
        if (over.failAudit !== undefined && e['event'] === over.failAudit) {
          throw new Error('disk full');
        }
        audit.push(e);
      },
    },
    now: () => now.value,
    onProblem: (m) => void problems.push(m),
    events: { emit: (e) => void events.push(e) },
    requests: {
      adminPublicKey: () => admin.publicKey,
      list: () => ({ machine: { uuid: B, name: 'target' }, policyMode: 'admin' as const, chain: { ok: true as const }, pendingTotal: 0, allowedNow: 0, waiting: [], pending: [] }),
    },
    ...(over.allowSets === false ? {} : { allowSets: { store, recipients: () => recipients } }),
  };
  const listener = await startPeerListener(deps, { host: '127.0.0.1', port: 0 });
  closers.push(() => listener.close());
  const connectAs = async (key: typeof caller): Promise<PeerSession> => {
    const s = await connectToPeer({ identity: key, host: '127.0.0.1', port: listener.port, expectedPeerPublicKey: target.publicKey, pairSecret: secret });
    closers.push(() => s.close());
    return s;
  };
  const exchange = async (key: typeof caller, frame: unknown): Promise<any> => {
    const s = await connectAs(key);
    s.send(frame);
    return await s.next();
  };
  const submit = async (): Promise<any> => exchange(caller, { type: 'allow-set-request', request: signAllowSetRequest(newAllowSetRequest({ source: A, target: B, mode: 'submit', ttl: 3600, manifest: manifestOf(), why: 'agent run', now: now.value }), caller.privateKeyPkcs8) });
  const status = async (): Promise<any> => exchange(caller, { type: 'allow-set-request', request: signAllowSetRequest(newAllowSetRequest({ source: A, target: B, mode: 'status', ttl: 3600, manifest: manifestOf(), now: now.value }), caller.privateKeyPkcs8) });
  const list = async (): Promise<any> => exchange(adminMachine, { type: 'requests-list', request: signRequestsList(newRequestsList({ source: C, target: B, limit: 10, now: now.value }), admin.privateKeyPkcs8) });
  return { submit, status, list, exchange, adminMachine, stranger, caller, store, sets: () => store.transact((d) => ({ data: d, changed: false, result: d })), audit, problems, now, policy, policyBefore, events, resolve: (key: typeof caller, frame: unknown) => exchange(key, frame) };
}

describe('requests-list carries the sets that wait', () => {
  it('the admin reads the open sets of every caller with their entries, parsed by the strict reader', async () => {
    const w = await world();
    const sent = await w.submit();
    const raw = await w.list();
    expect(raw.type).toBe('requests-list');
    const parsed = parseRequestsListAnswer(raw, raw.id);
    if (!parsed.ok) {
      throw new Error(parsed.message);
    }
    expect(parsed.answer.sets).toHaveLength(1);
    expect(parsed.answer.sets?.[0]).toMatchObject({ id: sent.setId, peer: A, peerName: 'caller-a', name: 'task remote', tool: 'task 1', why: 'agent run', declined: [] });
    expect(parsed.answer.sets?.[0]?.entries.map((e) => e.text)).toEqual(['flow status', 'flow list', 'flow show <flowId:name> --json']);
    expect(parsed.answer.setsTotal).toBe(1);
  });

  it('no set waiting: no `sets` key, so an answer is unchanged for anyone who does not know the field', async () => {
    const w = await world();
    const raw = await w.list();
    expect('sets' in raw).toBe(false);
  });

  it('a target without the sets feature (an older build) answers as before', async () => {
    const w = await world({ allowSets: false });
    const raw = await w.list();
    expect(raw.type).toBe('requests-list');
    expect('sets' in raw).toBe(false);
  });

  it('a set that ended (denied, withdrawn) is no longer offered', async () => {
    const w = await world();
    const sent = await w.submit();
    await w.resolve(w.adminMachine, buildAllowSetResolve({ id: sent.setId, deny: true, reason: 'not now' }));
    expect('sets' in (await w.list())).toBe(false);
  });

  it('a damaged sets file does not hide the rest of the list: setsError names the file and the fix, and it is told once to the log', async () => {
    const broken: AllowSetStore = {
      transact: () => {
        throw new Error('allow-sets.json cannot be used (not valid JSON): delete <configDir>/allow-sets.json');
      },
    };
    const w = await world({ store: broken });
    const raw = await w.list();
    expect(raw.type).toBe('requests-list');
    expect(raw.setsError).toMatch(/allow-sets\.json cannot be used/);
    expect('sets' in raw).toBe(false);
    await w.list();
    expect(w.problems.filter((p) => /allow sets/.test(p))).toHaveLength(1);
  });
});

describe('allow-set-resolve on the target', () => {
  it('a notice recipient declines entries: the set stays, the caller reads them declined, the audit names who, the policy is untouched', async () => {
    const w = await world();
    const sent = await w.submit();
    const ack = await w.resolve(w.adminMachine, buildAllowSetResolve({ id: sent.setId.slice(0, 8), declined: [2] }));
    expect(ack).toMatchObject({ type: 'allow-set-resolve-ack', id: sent.setId, state: 'open', declined: [2] });
    expect(w.sets().sets[0]?.declined).toEqual([2]);
    const status = await w.status();
    expect(status.entries.map((e: { state: string }) => e.state)).toEqual(['waiting', 'declined', 'waiting']);
    const line = w.audit.find((e) => e.event === 'allow-set-resolved');
    expect(line).toMatchObject({ by: C, byName: 'laptop', setId: sent.setId, declined: [2] });
    expect(JSON.stringify(w.policy)).toBe(w.policyBefore);
  });

  it('a Deny closes the set with the reason, the caller reads denied and the reason, the audit records the end', async () => {
    const w = await world();
    const sent = await w.submit();
    const ack = await w.resolve(w.adminMachine, buildAllowSetResolve({ id: sent.setId, deny: true, reason: 'not on this machine' }));
    expect(ack).toMatchObject({ type: 'allow-set-resolve-ack', state: 'denied' });
    const status = await w.status();
    expect(status).toMatchObject({ state: 'denied', reason: 'not on this machine' });
    expect(status.entries.map((e: { state: string }) => e.state)).toEqual(['declined', 'declined', 'declined']);
    expect(w.audit.find((e) => e.event === 'allow-set-ended' && e.outcome === 'denied')).toMatchObject({ setId: sent.setId, by: C, note: 'not on this machine' });
    expect(JSON.stringify(w.policy)).toBe(w.policyBefore);
  });

  it('MACH-289: a Deny is told to the queue as machine.request.decided (the set id, the asking peer, denied), a decline that leaves the set open is not', async () => {
    const w = await world();
    const sent = await w.submit();
    await w.resolve(w.adminMachine, buildAllowSetResolve({ id: sent.setId, declined: [2] }));
    expect(w.events).toEqual([]);
    await w.resolve(w.adminMachine, buildAllowSetResolve({ id: sent.setId, deny: true, reason: 'no' }));
    expect(w.events).toEqual([{ name: 'machine.request.decided', payload: { machine: B, peer: A, id: sent.setId, decision: 'denied', version: null, at: '2027-01-15T08:00:00.000Z' } }]);
    expectDeclaredPayload(w.events[0]!);
    await w.resolve(w.adminMachine, buildAllowSetResolve({ id: sent.setId, deny: true }));
    expect(w.events).toHaveLength(1);
  });

  it('refuses a machine that is not in the notice-recipients list, naming the fix; nothing changes', async () => {
    const w = await world();
    const sent = await w.submit();
    const refused = await w.resolve(w.stranger, buildAllowSetResolve({ id: sent.setId, deny: true }));
    expect(refused).toMatchObject({ type: 'refused', reason: 'not-a-recipient' });
    expect(refused.message).toMatch(/machine admin notify-to/);
    expect(w.sets().sets[0]?.closed).toBeUndefined();
    expect(w.audit.some((e) => e.event === 'allow-set-resolved')).toBe(false);
  });

  it('refuses when this machine holds no notice-recipients list', async () => {
    const w = await world({ recipients: 'none' });
    const sent = await w.submit();
    const refused = await w.resolve(w.adminMachine, buildAllowSetResolve({ id: sent.setId, deny: true }));
    expect(refused).toMatchObject({ type: 'refused', reason: 'not-a-recipient' });
    expect(refused.message).toMatch(/machine admin resend/);
  });

  it('the caller itself cannot resolve its own set (it is not a recipient)', async () => {
    const w = await world();
    const sent = await w.submit();
    const refused = await w.resolve(w.caller, buildAllowSetResolve({ id: sent.setId, deny: true }));
    expect(refused).toMatchObject({ type: 'refused', reason: 'not-a-recipient' });
  });

  it('refuses an unknown set, an entry out of range, and a malformed frame, with the cause', async () => {
    const w = await world();
    const sent = await w.submit();
    expect(await w.resolve(w.adminMachine, buildAllowSetResolve({ id: 'deadbeef', deny: true }))).toMatchObject({ type: 'refused', reason: 'unknown-set' });
    expect(await w.resolve(w.adminMachine, buildAllowSetResolve({ id: sent.setId, declined: [9] }))).toMatchObject({ type: 'refused', reason: 'bad-entry' });
    expect(await w.resolve(w.adminMachine, { type: 'allow-set-resolve', id: sent.setId, extra: 1 })).toMatchObject({ type: 'refused', reason: 'bad-allow-set-resolve' });
  });

  it('audits BEFORE it changes: when the audit log cannot be written nothing is resolved', async () => {
    const w = await world({ failAudit: 'allow-set-resolved' });
    const sent = await w.submit();
    const refused = await w.resolve(w.adminMachine, buildAllowSetResolve({ id: sent.setId, deny: true, reason: 'no' }));
    expect(refused).toMatchObject({ type: 'refused', reason: 'audit-unavailable' });
    expect(w.sets().sets[0]?.closed).toBeUndefined();
  });

  it('a target without the sets feature answers unknown-message, as an older build does', async () => {
    const w = await world({ allowSets: false });
    const refused = await w.resolve(w.adminMachine, buildAllowSetResolve({ id: 'deadbeef', deny: true }));
    expect(refused).toMatchObject({ type: 'refused', reason: 'unknown-message' });
  });

  it('the audit lines hold ids, names and counts, never the text of an entry', async () => {
    const w = await world();
    const sent = await w.submit();
    await w.resolve(w.adminMachine, buildAllowSetResolve({ id: sent.setId, declined: [1] }));
    const text = JSON.stringify(w.audit.filter((e) => e.event === 'allow-set-resolved'));
    expect(text).not.toContain('flow status');
    expect(text).not.toContain('manifest');
  });
});
