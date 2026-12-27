import { allowSetDigest, buildRequestsListAnswer, manifestToWire, parseManifest, parseRequestsListAnswer, recordSentSet, sentSetView, type ReadRequestsListAnswer } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { keptRemotePage } from './keptRequests.js';

// MACH-250: a peer that does not answer must not hide what it holds for its owner. The page lists the last good read ("as of <time>") and what this machine asked it for ("pending delivery").
const SELF = { uuid: '3b4e28ba-2fa1-4d3b-a3f4-0123456789ab', name: 'yoga6' };
const PEER = { uuid: '0a4e28ba-2fa1-4d3b-a3f4-0123456789ab', name: 'thinkcentre' };
const REQ = '5a4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const SET_ID = '9a4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const NOW = 1_800_000_000;
const FAILURE = { reason: 'unreachable', message: 'cannot reach thinkcentre: cannot connect to "thinkcentre" at 10.0.0.2:4000 (timeout)' };

const manifest = (text = 'flow status') => {
  const parsed = parseManifest(JSON.stringify({ v: 1, name: 'sbx ssh', entries: [{ id: 'a', shell: 'sh', text }] }), 'sh');
  if (!parsed.ok) {
    throw new Error('invalid');
  }
  return parsed.manifest;
};

function sent(state: 'pending-delivery' | 'delivered', over: { setId?: string; ttl?: number; sentAt?: number } = {}) {
  const record = recordSentSet({ v: 1, sent: [] }, { requestId: REQ, target: PEER, manifest: manifest(), ttl: over.ttl ?? 86_400, now: over.sentAt ?? NOW - 600 }).sent[0]!;
  const s = state === 'delivered' ? { ...record, state, deliveredAt: NOW - 590, ...(over.setId === undefined ? {} : { setId: over.setId }) } : record;
  return { state: s.state, sentAt: s.sentAt, ...(s.deliveredAt === undefined ? {} : { deliveredAt: s.deliveredAt }), view: sentSetView(s, SELF) };
}

function cachedAnswer(at: number, over: { withSet?: boolean } = {}): { at: number; answer: ReadRequestsListAnswer } {
  const set = { id: SET_ID, peer: SELF.uuid, peerName: 'yoga6', digest: allowSetDigest(manifest()), name: 'sbx ssh', createdAt: at - 100, expiresAt: at + 80_000, declined: [], manifest: manifestToWire(manifest()) };
  const wire = buildRequestsListAnswer(
    {
      id: 'a1b2c3d4-0000-4000-8000-000000000000',
      machine: PEER,
      policyMode: 'admin',
      now: at + 3,
      chain: { ok: true },
      pendingTotal: 1,
      allowedNow: 0,
      waiting: [{ id: '00000001-0000-4000-8000-000000000000', peer: SELF.uuid, shell: 'sh', command: 'echo held', since: at - 5, deadline: at + 595 }],
      pending: [{ peer: SELF.uuid, peerName: 'yoga6', shell: 'sh', command: 'ls', count: 2, firstSeen: at - 50, lastSeen: at - 10, reason: 'not-listed' }],
      ...(over.withSet === false ? {} : { sets: [set as never], setsTotal: 1 }),
    },
    1_048_576,
  );
  const parsed = parseRequestsListAnswer(JSON.parse(JSON.stringify(wire)), 'a1b2c3d4-0000-4000-8000-000000000000');
  if (!parsed.ok) {
    throw new Error(parsed.message);
  }
  return { at, answer: parsed.answer };
}

type Kept = Parameters<typeof keptRemotePage>[0]['kept'];
const keptOf = (over: Partial<Extract<Kept, { ok: true }>> = {}): Kept => ({ ok: true, peer: PEER, self: SELF, now: NOW, sent: [], warnings: [], ...over });
// The daemon command `allowContext` of the policy this machine signed for the peer: none here.
const call = async (): Promise<unknown> => ({ ok: true, current: null });
const page = (kept: Kept, failure = FAILURE) => keptRemotePage({ kept, failure, call, nowSeconds: NOW });

describe('the page of a peer that does not answer', () => {
  it('lists a request that was never delivered as pending delivery, approvable, with the failure kept', async () => {
    const out = await page(keptOf({ sent: [sent('pending-delivery')] }));
    expect(out?.offline).toMatchObject({ kind: 'unreachable', message: FAILURE.message });
    expect(out?.sets).toHaveLength(1);
    expect(out?.sets[0]).toMatchObject({ name: 'sbx ssh', id: REQ, provenance: { kind: 'pending-delivery', at: NOW - 600 }, machine: PEER });
    expect(out?.sets[0]?.entries[0]).toMatchObject({ pickable: true, selected: true, text: 'flow status' });
    expect(out?.allow.available).toBe(true);
    expect(out?.count).toBe(1);
  });

  it('lists a delivered request under the id the peer gave it, as of the answer of the peer', async () => {
    const out = await page(keptOf({ sent: [sent('delivered', { setId: SET_ID })] }));
    expect(out?.sets[0]).toMatchObject({ id: SET_ID, provenance: { kind: 'as-of', at: NOW - 590 } });
  });

  it('lists the last good read as of its time, and does not list a held request (a live connection that cannot have outlived the peer)', async () => {
    const out = await page(keptOf({ cache: cachedAnswer(NOW - 3600) }));
    expect(out?.sets).toHaveLength(1);
    expect(out?.sets[0]).toMatchObject({ id: SET_ID, provenance: { kind: 'as-of', at: NOW - 3600 } });
    expect(out?.pending).toHaveLength(1);
    expect(out?.waiting).toEqual([]);
    expect(out?.offline).toMatchObject({ kind: 'unreachable', cacheAt: NOW - 3600 });
  });

  it('shows the time left of a set on the present clock, not the clock of the read', async () => {
    const out = await page(keptOf({ cache: cachedAnswer(NOW - 3600) }));
    // expires at (at + 80000) = NOW + 76400
    expect(out?.sets[0]?.secondsLeft).toBeGreaterThan(76_000);
    expect(out?.sets[0]?.secondsLeft).toBeLessThanOrEqual(76_400);
  });

  it('a set known by both the cache and what was sent is listed once, with the older certainty (the read of the peer)', async () => {
    const out = await page(keptOf({ cache: cachedAnswer(NOW - 3600), sent: [sent('delivered', { setId: SET_ID })] }));
    expect(out?.sets).toHaveLength(1);
    expect(out?.sets[0]?.provenance).toEqual({ kind: 'as-of', at: NOW - 3600 });
  });

  it('a set that expired since is not listed', async () => {
    const out = await page(keptOf({ cache: cachedAnswer(NOW - 90_000) }));
    expect(out?.sets).toEqual([]);
  });

  it('says it when the policy mode of the peer was never read', async () => {
    const out = await page(keptOf({ sent: [sent('pending-delivery')] }));
    expect(out?.notes.join(' ')).toMatch(/never read/);
  });

  it('nothing kept: nothing to show instead of the failure', async () => {
    expect(await page(keptOf())).toBeUndefined();
  });

  it('the daemon refused to read what is kept: nothing to show', async () => {
    expect(await page({ ok: false, reason: 'unknown-peer', message: 'x' })).toBeUndefined();
  });

  it('a kept file that is damaged is told in the notes, not hidden', async () => {
    const out = await page(keptOf({ sent: [sent('pending-delivery')], warnings: ['sent-sets.json cannot be used (x)'] }));
    expect(out?.notes.join(' ')).toMatch(/sent-sets\.json cannot be used/);
  });
});
