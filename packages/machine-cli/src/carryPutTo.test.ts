import { randomBytes } from 'node:crypto';
import { CarryStore, DOCUMENT_DOMAIN_V2, documentId, generateSigningKeyPair, signDocument, type Json, type SignedDocument, type SigningKeyPair } from '@wadeck-app/machine-core';
import { connectToPeer } from '@wadeck-app/machine-transport';
import { afterEach, describe, expect, it } from 'vitest';
import { putToCarrier, type PutToCarrierDeps } from './carrySync.js';
import { startPeerListener, type PeerServiceDeps } from './peerService.js';

// carriers.md WP-11: the origin gives ONE document to ONE carrier (`carry-put`, answered `carry-stored`), against a REAL listener on loopback.

const NOW = 1_800_000_000;
const admin = generateSigningKeyPair();
const secret = randomBytes(32);
const closers: Array<() => void> = [];
afterEach(() => {
  while (closers.length > 0) closers.pop()?.();
});
const uuidOf = (n: number): string => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;

interface Node {
  uuid: string;
  name: string;
  key: SigningKeyPair;
  store: CarryStore;
  port: number | undefined;
}
const nodes = new Map<string, Node>();
const byKey = (k: string): Node | undefined => [...nodes.values()].find((n) => n.key.publicKey === k);

async function node(n: number, o: { listen?: boolean; carry?: boolean; hold?: boolean } = {}): Promise<Node> {
  const key = generateSigningKeyPair();
  const store = new CarryStore({ isKnownAddressee: () => true, now: () => NOW });
  const me: Node = { uuid: uuidOf(n), name: `m${n}`, key, store, port: undefined };
  nodes.set(me.uuid, me);
  if (o.listen !== false) {
    const deps: PeerServiceDeps = {
      self: { uuid: me.uuid, name: me.name, createdAt: '', identity: key },
      directory: { lookup: (k) => (byKey(k) && k !== key.publicKey ? { peerId: (byKey(k) as Node).uuid, name: (byKey(k) as Node).name, pairSecret: secret } : undefined) },
      policy: () => undefined,
      usage: { count: () => 0, record: () => undefined },
      audit: { write: () => undefined },
      now: () => NOW,
      run: async () => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false, truncated: false, outputNotUtf8: false, durationMs: 1 }),
      onProblem: () => undefined,
      revocation: { state: () => ({ digest: '0'.repeat(64), version: 0, lists: [] }), install: () => ({ changed: false }), seen: () => undefined },
      ...(o.carry === false ? {} : { carry: { store, adminPublicKey: () => admin.publicKey, identityKeyOf: (u: string) => nodes.get(u)?.key.publicKey, hold: () => (o.hold === false ? { hold: false as const, fix: 'run `machine carry on` on that machine' } : { hold: true as const }) } }),
    };
    const listener = await startPeerListener(deps, { host: '127.0.0.1', port: 0 });
    me.port = listener.port;
    closers.push(() => listener.close());
  }
  return me;
}

const sign = (to: string, n: number): SignedDocument => {
  const body = { v: 2, kind: 'policy', to, id: documentId(`put:${n}`), issuedAt: NOW - 100, expiresAt: NOW + 100_000, payload: { sealed: 'c2VhbGVk' } };
  return { body, signature: signDocument(DOCUMENT_DOMAIN_V2, body as unknown as Json, admin.privateKeyPkcs8) } as unknown as SignedDocument;
};

const depsOf = (me: Node, over: Partial<PutToCarrierDeps> = {}): PutToCarrierDeps => ({
  self: { uuid: me.uuid, name: me.name, createdAt: '', identity: me.key },
  peerOf: (u) => {
    const p = nodes.get(u);
    return p === undefined ? undefined : { peerId: p.uuid, name: p.name, identityPublicKey: p.key.publicKey, pairSecret: secret };
  },
  connect: async (peer) => {
    const t = nodes.get(peer.peerId) as Node;
    if (t.port === undefined) {
      throw new Error(`connect ECONNREFUSED 127.0.0.1 (${t.name} does not listen)`);
    }
    const s = await connectToPeer({ identity: me.key, host: '127.0.0.1', port: t.port, expectedPeerPublicKey: t.key.publicKey, pairSecret: secret });
    closers.push(() => s.close());
    return s;
  },
  revocation: { state: () => ({ digest: '0'.repeat(64), version: 0, lists: [] }), install: () => ({ changed: false }), seen: () => undefined },
  peerTrusted: () => true,
  stepTimeoutMs: 3000,
  ...over,
});

describe('putToCarrier', () => {
  it('stored: the carrier keeps a sealed copy for a third machine; the same document again is a duplicate', async () => {
    const me = await node(1, { listen: false });
    const c = await node(2);
    const doc = sign(uuidOf(5), 1);
    expect(await putToCarrier(depsOf(me), c.uuid, doc)).toEqual({ status: 'stored' });
    expect(c.store.has(doc.body.id)).toBe(true);
    expect(await putToCarrier(depsOf(me), c.uuid, doc)).toEqual({ status: 'duplicate' });
  });

  it('a carrier with the switch off refuses with its fix (not a silent success)', async () => {
    const me = await node(1, { listen: false });
    const c = await node(2, { hold: false });
    const r = await putToCarrier(depsOf(me), c.uuid, sign(uuidOf(5), 2));
    expect(r).toMatchObject({ status: 'refused', reason: 'not-a-carrier' });
    expect((r as { message: string }).message).toMatch(/machine carry on/);
    expect(c.store.count()).toBe(0);
  });

  it('a build without carriers: failed with the update fix', async () => {
    const me = await node(1, { listen: false });
    const c = await node(2, { carry: false });
    const r = await putToCarrier(depsOf(me), c.uuid, sign(uuidOf(5), 3));
    expect(r).toMatchObject({ status: 'failed' });
    expect((r as { message: string }).message).toMatch(/machine cli update/);
  });

  it('no connection: failed, flagged unreachable, with the cause', async () => {
    const me = await node(1, { listen: false });
    const c = await node(2, { listen: false });
    const r = await putToCarrier(depsOf(me), c.uuid, sign(uuidOf(5), 4));
    expect(r).toMatchObject({ status: 'failed', unreachable: true });
    expect((r as { message: string }).message).toMatch(/ECONNREFUSED/);
  });

  it('a peer this machine does not trust: failed, never dialed', async () => {
    const me = await node(1, { listen: false });
    const r = await putToCarrier(depsOf(me, { peerOf: () => undefined }), uuidOf(9), sign(uuidOf(5), 5));
    expect(r).toMatchObject({ status: 'failed' });
  });
});
