import { randomBytes } from 'node:crypto';
import {
  BACKOFF_DEFERRED_MS,
  CarryBackoff,
  CarryStore,
  DOCUMENT_DOMAIN_V2,
  buildCarryPut,
  documentId,
  generateSigningKeyPair,
  signDocument,
  verifyCarryAck,
  type Json,
  type SignedDocument,
  type SigningKeyPair,
} from '@wadeck-app/machine-core';
import { connectToPeer } from '@wadeck-app/machine-transport';
import { afterEach, describe, expect, it } from 'vitest';
import { runCarryRound, type CarrySyncDeps } from './carrySync.js';
import type { ApplyResult } from './documentApply.js';
import { startPeerListener, type PeerServiceDeps } from './peerService.js';

// carriers.md WP-9: the round client against REAL listeners (peerService, WP-8) on loopback, with fake document appliers. The scenario of story 4: a document
// held by a carrier reaches the machine that was offline, which signs an ack; the carrier drops its copy ONLY on that verified ack.

const NOW = 1_800_000_000;
const admin = generateSigningKeyPair();
const secret = randomBytes(32);
const closers: Array<() => void> = [];
afterEach(() => {
  while (closers.length > 0) closers.pop()?.();
});

const uuidOf = (n: number): string => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;

type Applier = (doc: SignedDocument) => ApplyResult;
const installAll: Applier = (doc) => ({ status: 'installed', kind: doc.body.kind, id: doc.body.id });

interface Node {
  uuid: string;
  name: string;
  key: SigningKeyPair;
  store: CarryStore;
  applied: SignedDocument[];
  audit: Array<Record<string, Json>>;
  port: number | undefined;
  apply: Applier;
  hold: boolean;
  frames: string[];
}

const nodes = new Map<string, Node>();
const byKey = (k: string): Node | undefined => [...nodes.values()].find((n) => n.key.publicKey === k);

async function node(n: number, over: { listen?: boolean; carry?: boolean; apply?: Applier; hold?: boolean } = {}): Promise<Node> {
  const key = generateSigningKeyPair();
  const store = new CarryStore({ isKnownAddressee: () => true, now: () => NOW });
  const me: Node = { uuid: uuidOf(n), name: `m${n}`, key, store, applied: [], audit: [], port: undefined, apply: over.apply ?? installAll, hold: over.hold ?? true, frames: [] };
  nodes.set(me.uuid, me);
  if (over.listen !== false) {
    const deps: PeerServiceDeps = {
      self: { uuid: me.uuid, name: me.name, createdAt: '', identity: key },
      directory: { lookup: (k) => (byKey(k) && k !== key.publicKey ? { peerId: (byKey(k) as Node).uuid, name: (byKey(k) as Node).name, pairSecret: secret } : undefined) },
      policy: () => undefined,
      usage: { count: () => 0, record: () => undefined },
      audit: { write: (e) => void me.audit.push(e) },
      now: () => NOW,
      run: async () => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false, truncated: false, outputNotUtf8: false, durationMs: 1 }),
      onProblem: () => undefined,
      revocation: { state: () => ({ digest: '0'.repeat(64), version: 0, lists: [] }), install: () => ({ changed: false }), seen: () => undefined },
      documents: {
        apply: (d) => {
          const doc = d as SignedDocument;
          const r = me.apply(doc);
          if (r.status === 'installed' || r.status === 'already-installed') {
            me.applied.push(doc);
          }
          return r;
        },
      },
      ...(over.carry === false
        ? {}
        : {
            carry: {
              store,
              adminPublicKey: () => admin.publicKey,
              identityKeyOf: (u: string) => nodes.get(u)?.key.publicKey,
              hold: () => (me.hold ? { hold: true as const } : { hold: false as const, fix: 'run `machine carry on`' }),
            },
          }),
    };
    const listener = await startPeerListener(deps, { host: '127.0.0.1', port: 0 });
    me.port = listener.port;
    closers.push(() => listener.close());
  }
  return me;
}

const sign = (o: { to: string; n: number; issuedAt?: number; kind?: string; sealed?: string }): SignedDocument => {
  const body = { v: 2, kind: o.kind ?? 'policy', to: o.to, id: documentId(`e2e:${o.n}`), issuedAt: o.issuedAt ?? NOW - 100 + o.n, expiresAt: NOW + 100_000, payload: { sealed: o.sealed ?? 'c2VhbGVk' } };
  return { body, signature: signDocument(DOCUMENT_DOMAIN_V2, body as unknown as Json, admin.privateKeyPkcs8) } as unknown as SignedDocument;
};
const put = (n: Node, d: SignedDocument): void => void n.store.put(d, { adminPublicKey: admin.publicKey, now: NOW });

function clientOf(me: Node, over: Partial<CarrySyncDeps> = {}): CarrySyncDeps & { clock: { ms: number }; backoff: CarryBackoff; logs: string[]; auditLines: Array<Record<string, Json>> } {
  const clock = { ms: 1_000_000 };
  const backoff = new CarryBackoff(() => clock.ms);
  const logs: string[] = [];
  const auditLines: Array<Record<string, Json>> = [];
  const deps = {
    self: { uuid: me.uuid, name: me.name, createdAt: '', identity: me.key },
    store: me.store,
    backoff,
    adminPublicKey: () => admin.publicKey,
    identityKeyOf: (u: string) => nodes.get(u)?.key.publicKey,
    peerOf: (u: string) => {
      const peer = nodes.get(u);
      return peer === undefined ? undefined : { peerId: peer.uuid, name: peer.name, identityPublicKey: peer.key.publicKey, pairSecret: secret };
    },
    connect: async (peer: { peerId: string; identityPublicKey: string }) => {
      const target = nodes.get(peer.peerId) as Node;
      me.frames.push(`connect ${target.name}`);
      const s = await connectToPeer({ identity: me.key, host: '127.0.0.1', port: target.port as number, expectedPeerPublicKey: target.key.publicKey, pairSecret: secret });
      closers.push(() => s.close());
      return s;
    },
    revocation: { state: () => ({ digest: '0'.repeat(64), version: 0, lists: [] }), install: () => ({ changed: false }), seen: () => undefined },
    peerTrusted: () => true,
    settings: () => ({ hold: me.hold, exclude: [], excludeAll: false }),
    applyOwn: (d: SignedDocument) => {
      const r = me.apply(d);
      if (r.status === 'installed' || r.status === 'already-installed') {
        me.applied.push(d);
      }
      return r;
    },
    now: () => NOW,
    onChanged: () => undefined,
    audit: (e: Record<string, Json>) => void auditLines.push(e),
    log: (l: string) => void logs.push(l),
    stepTimeoutMs: 3000,
    ...over,
  } as unknown as CarrySyncDeps;
  return Object.assign(deps, { clock, backoff, logs, auditLines });
}

describe('round client (WP-9)', () => {
  it('the machine that was offline pulls its document from a carrier, applies it, signs an ack, and the carrier drops its copy on that ack only', async () => {
    const b = await node(1, { listen: false });
    const c = await node(2);
    const doc = sign({ to: b.uuid, n: 1 });
    put(c, doc);
    const client = clientOf(b);
    const r = await runCarryRound(client, c.uuid);
    expect(r).toMatchObject({ status: 'done', reached: true });
    expect(b.applied).toEqual([doc]);
    const [ack] = b.store.acks();
    expect(ack).toMatchObject({ id: doc.body.id, to: b.uuid, outcome: 'installed' });
    expect(verifyCarryAck(ack, (u) => nodes.get(u)?.key.publicKey).status).toBe('verified');
    expect(c.store.has(doc.body.id)).toBe(false);
    expect(c.store.acks()).toHaveLength(1);
  });

  it('a holder that dials the addressee delivers, then keeps its copy until it collects the signed ack in the same session', async () => {
    const b = await node(1);
    const c = await node(2, { listen: false });
    const doc = sign({ to: b.uuid, n: 2 });
    put(c, doc);
    const r = await runCarryRound(clientOf(c), b.uuid);
    expect(r).toMatchObject({ status: 'done', reached: true, acked: [doc.body.id] });
    expect(b.applied).toEqual([doc]);
    expect(c.store.has(doc.body.id)).toBe(false);
    expect(c.store.acks()[0]).toMatchObject({ id: doc.body.id, to: b.uuid });
  });

  it('a holder hands a document for a third machine to another holder (carry-put); both keep a copy, nobody deletes without an ack', async () => {
    const d = await node(3, { listen: false });
    const c = await node(2);
    const x = await node(4, { listen: false });
    const doc = sign({ to: x.uuid, n: 3 });
    put(d, doc);
    const r = await runCarryRound(clientOf(d), c.uuid);
    expect(r).toMatchObject({ status: 'done', reached: true });
    expect(c.store.has(doc.body.id)).toBe(true);
    expect(d.store.has(doc.body.id)).toBe(true);
  });

  it('a machine pulls what a peer holds for a third machine and keeps it, unless its own switch is off', async () => {
    const c = await node(2);
    const x = await node(4, { listen: false });
    const doc = sign({ to: x.uuid, n: 4 });
    put(c, doc);
    const on = await node(5, { listen: false });
    expect(await runCarryRound(clientOf(on), c.uuid)).toMatchObject({ status: 'done' });
    expect(on.store.has(doc.body.id)).toBe(true);
    const off = await node(6, { listen: false, hold: false });
    expect(await runCarryRound(clientOf(off), c.uuid)).toMatchObject({ status: 'done' });
    expect(off.store.has(doc.body.id)).toBe(false);
  });

  it('a document the target refuses stays held, is never deleted nor acked, and is not offered again before its back-off ends (fake clock)', async () => {
    let calls = 0;
    const b = await node(1, {
      apply: (doc) => {
        calls += 1;
        return { status: 'refused', reason: 'install-refused', kind: doc.body.kind, id: doc.body.id, message: 'policy refused (rollback): older' };
      },
    });
    const c = await node(2, { listen: false });
    const doc = sign({ to: b.uuid, n: 5 });
    put(c, doc);
    const client = clientOf(c);
    const first = await runCarryRound(client, b.uuid);
    expect(first).toMatchObject({ status: 'done', refused: [{ id: doc.body.id, reason: 'install-refused' }] });
    expect(c.store.has(doc.body.id)).toBe(true);
    expect(c.store.acks()).toEqual([]);
    await runCarryRound(client, b.uuid);
    expect(calls).toBe(1);
    client.clock.ms += 3_600_000;
    await runCarryRound(client, b.uuid);
    expect(calls).toBe(2);
    // second refusal: 2 h
    client.clock.ms += 3_600_000;
    await runCarryRound(client, b.uuid);
    expect(calls).toBe(2);
    client.clock.ms += 3_600_000;
    await runCarryRound(client, b.uuid);
    expect(calls).toBe(3);
  });

  it('a deferred refusal is reported for a one-shot retry (10 minutes) and the copy stays', async () => {
    const b = await node(1, { apply: (doc) => ({ status: 'deferred', reason: 'not-yet-valid', kind: doc.body.kind, id: doc.body.id, message: 'starts later' }) });
    const c = await node(2, { listen: false });
    const doc = sign({ to: b.uuid, n: 6 });
    put(c, doc);
    const r = await runCarryRound(clientOf(c), b.uuid);
    expect(r.deferred).toEqual([{ id: doc.body.id, retryAfterMs: BACKOFF_DEFERRED_MS }]);
    expect(c.store.has(doc.body.id)).toBe(true);
  });

  it('a policy waiting for its predecessor is installed in the same session when the predecessor is handed over first (oldest first)', async () => {
    const seen: number[] = [];
    const b = await node(1, {
      apply: (doc) => {
        const version = Number((doc.body as unknown as { id: string }).id === documentId('e2e:8') ? 7 : 6);
        if (version === 7 && !seen.includes(6)) {
          return { status: 'waiting', reason: 'waiting-predecessor', kind: doc.body.kind, id: doc.body.id, message: 'v6 first', version: 7, baseVersion: 6 };
        }
        seen.push(version);
        return { status: 'installed', kind: doc.body.kind, id: doc.body.id };
      },
    });
    const c = await node(2, { listen: false });
    const v6 = sign({ to: b.uuid, n: 7, issuedAt: NOW - 500 });
    const v7 = sign({ to: b.uuid, n: 8, issuedAt: NOW - 100 });
    put(c, v7);
    put(c, v6);
    const r = await runCarryRound(clientOf(c), b.uuid);
    expect(seen).toEqual([6, 7]);
    expect(r.acked?.sort()).toEqual([v6.body.id, v7.body.id].sort());
    expect(c.store.count()).toBe(0);
  });

  it('a peer without carrier support (an older build) is named with the fix and nothing is changed', async () => {
    const old = await node(2, { carry: false });
    const c = await node(1, { listen: false });
    put(c, sign({ to: uuidOf(4), n: 9 }));
    const r = await runCarryRound(clientOf(c), old.uuid);
    expect(r).toMatchObject({ status: 'not-a-carrier', reached: true, message: expect.stringMatching(/machine cli update/) });
    expect(c.store.count()).toBe(1);
  });

  it('a peer that turns out revoked at the hello gets nothing: no carry frame is sent', async () => {
    const c = await node(2);
    const me = await node(1, { listen: false });
    put(me, sign({ to: c.uuid, n: 10 }));
    const r = await runCarryRound(clientOf(me, { peerTrusted: () => false }), c.uuid);
    expect(r.status).toBe('revoked');
    expect(c.audit.filter((e) => String(e['event']).startsWith('carry-'))).toEqual([]);
    expect(c.applied).toEqual([]);
  });

  it('a peer this machine does not trust is not dialed at all', async () => {
    const me = await node(1, { listen: false });
    const client = clientOf(me, { peerOf: () => undefined });
    expect(await runCarryRound(client, uuidOf(9))).toMatchObject({ status: 'unknown-peer', reached: false });
    expect(me.frames).toEqual([]);
  });

  it('a peer that cannot be reached is reported, never thrown', async () => {
    const me = await node(1, { listen: false });
    const down = await node(2, { listen: false });
    const r = await runCarryRound(clientOf(me, { connect: async () => Promise.reject(new Error('no connection to m2 within 3000 ms')) }), down.uuid);
    expect(r).toMatchObject({ status: 'unreachable', reached: false, message: expect.stringMatching(/no connection/) });
  });

  it('an excluded peer gets only the documents addressed to itself, never a document for a third machine', async () => {
    const c = await node(2);
    const me = await node(1, { listen: false });
    const third = sign({ to: uuidOf(4), n: 11 });
    const mine = sign({ to: c.uuid, n: 12 });
    put(me, third);
    put(me, mine);
    const r = await runCarryRound(clientOf(me, { settings: () => ({ hold: true, exclude: [c.uuid], excludeAll: false }) }), c.uuid);
    expect(r.status).toBe('done');
    expect(c.store.has(third.body.id)).toBe(false);
    expect(c.applied).toEqual([mine]);
  });

  it('a damaged settings file hands nothing to a third machine (fail closed)', async () => {
    const c = await node(2);
    const me = await node(1, { listen: false });
    put(me, sign({ to: uuidOf(4), n: 13 }));
    await runCarryRound(clientOf(me, { settings: () => ({ hold: false, exclude: [], excludeAll: true, problem: 'carry-settings.json is damaged' }) }), c.uuid);
    expect(c.store.count()).toBe(0);
  });

  it('the 30 per minute limit of carry-put stops the pushes, says so and asks for one retry', async () => {
    const c = await node(2);
    const me = await node(1, { listen: false });
    for (let i = 0; i < 32; i++) put(me, sign({ to: uuidOf(4), n: 100 + i }));
    const r = await runCarryRound(clientOf(me), c.uuid);
    expect(c.store.count()).toBe(30);
    expect(r.deferred?.length).toBeGreaterThanOrEqual(1);
    expect(me.store.count()).toBe(32);
  });

  it('the frames of a bad hello answer are a failure with the cause, not a hang', async () => {
    const me = await node(1, { listen: false });
    const c = await node(2);
    const r = await runCarryRound(
      clientOf(me, {
        connect: async () => ({ peerPublicKey: 'x', peerId: c.uuid, send: () => undefined, next: () => new Promise(() => undefined), close: () => undefined }),
        stepTimeoutMs: 50,
        catchUpTimeoutMs: 50,
      } as Partial<CarrySyncDeps>),
      c.uuid,
    );
    expect(r).toMatchObject({ status: 'failed', reached: false, message: expect.stringMatching(/no answer/) });
  });

  it('a carry-put sent by hand to a listener is answered carry-stored (the pairing the client relies on)', async () => {
    const c = await node(2);
    const me = await node(1, { listen: false });
    const doc = sign({ to: uuidOf(4), n: 14 });
    const s = await connectToPeer({ identity: me.key, host: '127.0.0.1', port: c.port as number, expectedPeerPublicKey: c.key.publicKey, pairSecret: secret });
    closers.push(() => s.close());
    s.send({ type: 'hello', revocationDigest: '0'.repeat(64), revocationVersion: 0 });
    await s.next();
    s.send(buildCarryPut(doc));
    expect(await s.next()).toMatchObject({ type: 'carry-stored', status: 'stored' });
  });
});
