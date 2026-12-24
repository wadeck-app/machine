import { randomBytes } from 'node:crypto';
import {
  CARRY_PUT_FRAME_BYTES,
  CarryStore,
  DOCUMENT_DOMAIN_V2,
  buildCarryAck,
  buildCarryAckFrame,
  buildCarryHave,
  buildCarryPut,
  buildCarryWant,
  buildDeliverDocument,
  documentId,
  generateSigningKeyPair,
  signDocument,
  verifyCarryAck,
  type Json,
  type SignedDocument,
} from '@wadeck-app/machine-core';
import { connectToPeer, type PeerSession } from '@wadeck-app/machine-transport';
import { afterEach, describe, expect, it } from 'vitest';
import type { ApplyResult } from './documentApply.js';
import { MAX_CARRY_FRAMES_PER_MINUTE, startPeerListener, type PeerServiceDeps } from './peerService.js';

// carriers.md WP-8: the listener side of `carry-have`, `carry-want`, `carry-ack` and the `carry-stored` answer of `carry-put`. In-process listener on
// loopback with a fake document applier (nothing leaves this machine).

const A = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab'; // the dialer
const B = '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345'; // this machine (listener)
const D = '44444444-4444-4444-8444-444444444444'; // a third machine
const NOW = 1_800_000_000;
const HELLO = { type: 'hello', revocationDigest: '0'.repeat(64), revocationVersion: 0 };

const closers: Array<() => void> = [];
afterEach(() => {
  while (closers.length > 0) closers.pop()?.();
});

async function world(over: { hold?: boolean; apply?: (document: unknown) => ApplyResult; revokedAddressees?: string[] } = {}) {
  const admin = generateSigningKeyPair();
  const a = generateSigningKeyPair();
  const b = generateSigningKeyPair();
  const d = generateSigningKeyPair();
  const secret = randomBytes(32);
  const audit: Array<Record<string, Json>> = [];
  const problems: string[] = [];
  const stored: string[] = [];
  const store = new CarryStore({ isKnownAddressee: () => true, isRevokedAddressee: (u) => (over.revokedAddressees ?? []).includes(u), now: () => NOW });
  const sign = (o: { to?: string; id?: string; sealed?: string; kind?: string } = {}): SignedDocument => {
    const body = { v: 2, kind: o.kind ?? 'policy', to: o.to ?? D, id: o.id ?? documentId('f:1'), issuedAt: NOW - 10, expiresAt: NOW + 1000, payload: { sealed: o.sealed ?? 'c2VhbGVk' } };
    return { body, signature: signDocument(DOCUMENT_DOMAIN_V2, body as unknown as Json, admin.privateKeyPkcs8) } as unknown as SignedDocument;
  };
  const deps: PeerServiceDeps = {
    self: { uuid: B, name: 'b', createdAt: '', identity: b },
    directory: { lookup: (key) => (key === a.publicKey ? { peerId: A, name: 'a', pairSecret: secret } : undefined) },
    policy: () => undefined,
    usage: { count: () => 0, record: () => undefined },
    audit: { write: (e) => void audit.push(e) },
    now: () => NOW,
    run: async () => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false, truncated: false, outputNotUtf8: false, durationMs: 1 }),
    onProblem: (m) => void problems.push(m),
    revocation: { state: () => ({ digest: '0'.repeat(64), version: 0, lists: [] }), install: () => ({ changed: false }), seen: () => undefined },
    documents: { apply: over.apply ?? ((doc) => ({ status: 'installed', kind: 'policy', id: (doc as SignedDocument).body.id })) },
    carry: {
      store,
      adminPublicKey: () => admin.publicKey,
      identityKeyOf: (u) => (u === D ? d.publicKey : u === A ? a.publicKey : undefined),
      onStored: (to) => void stored.push(to),
      ...(over.hold === undefined ? {} : { hold: () => (over.hold ? { hold: true as const } : { hold: false as const, fix: 'run `machine carry on` on b' }) }),
    },
  };
  const listener = await startPeerListener(deps, { host: '127.0.0.1', port: 0 });
  closers.push(() => listener.close());
  const connect = async (hello = true): Promise<PeerSession> => {
    const s = await connectToPeer({ identity: a, host: '127.0.0.1', port: listener.port, expectedPeerPublicKey: b.publicKey, pairSecret: secret });
    closers.push(() => s.close());
    if (hello) {
      s.send(HELLO);
      expect(await s.next()).toMatchObject({ type: 'hello' });
    }
    return s;
  };
  /** One frame, one answer (every carry frame of this batch is answered, except a silent `carry-ack`). */
  const ask = async (frame: unknown, hello = true): Promise<any> => {
    const s = await connect(hello);
    s.send(frame);
    return s.next();
  };
  const ackOf = (doc: SignedDocument, outcome: 'installed' | 'already-installed' = 'installed') => buildCarryAck({ id: doc.body.id, to: doc.body.to, outcome, exp: doc.body.expiresAt }, d.privateKeyPkcs8);
  return { admin, audit, problems, stored, store, sign, ask, connect, ackOf, b, d };
}

describe('carry-have', () => {
  it('is answered with this machine inventory, the documents of the dialer first', async () => {
    const w = await world();
    w.store.put(w.sign({ to: D, id: documentId('f:old') }), { adminPublicKey: w.admin.publicKey, now: NOW });
    w.store.put(w.sign({ to: A, id: documentId('f:mine') }), { adminPublicKey: w.admin.publicKey, now: NOW });
    const answer = await w.ask(buildCarryHave({ held: [], acks: [] }));
    expect(answer).toMatchObject({ type: 'carry-have', acks: [] });
    expect(answer.held[0]).toBe(documentId('f:mine'));
    expect(answer.held).toHaveLength(2);
  });

  it('applies the verified acks of the dialer: the copy is dropped, an unverifiable ack is ignored and said', async () => {
    const w = await world();
    const doc = w.sign();
    const other = w.sign({ to: '55555555-5555-4555-8555-555555555555', id: documentId('f:2') });
    w.store.put(doc, { adminPublicKey: w.admin.publicKey, now: NOW });
    w.store.put(other, { adminPublicKey: w.admin.publicKey, now: NOW });
    const unknownKey = generateSigningKeyPair();
    const unverifiable = buildCarryAck({ id: other.body.id, to: other.body.to, outcome: 'installed', exp: other.body.expiresAt }, unknownKey.privateKeyPkcs8);
    const answer = await w.ask(buildCarryHave({ held: [], acks: [w.ackOf(doc), unverifiable] }));
    expect(answer.type).toBe('carry-have');
    expect(w.store.has(doc.body.id)).toBe(false);
    expect(w.store.has(other.body.id)).toBe(true);
    expect(w.audit.find((e) => e['event'] === 'carry-have')).toMatchObject({ source: A, dropped: 1, ignored: 1 });
  });

  it('is refused before the hello of the session, with the fix', async () => {
    const w = await world();
    expect(await w.ask(buildCarryHave({ held: [], acks: [] }), false)).toMatchObject({ type: 'refused', reason: 'carry-before-hello', message: expect.stringMatching(/hello/) });
  });

  it('refuses an unknown field, more than 128 ids or a bad id as bad-carry and answers nothing else', async () => {
    const w = await world();
    expect(await w.ask({ ...buildCarryHave({ held: [], acks: [] }), who: 1 })).toMatchObject({ type: 'refused', reason: 'bad-carry', message: expect.stringMatching(/unknown field/) });
    const ids = Array.from({ length: 129 }, (_, i) => documentId(`many:${i}`));
    expect(await w.ask({ type: 'carry-have', held: ids, acks: [] })).toMatchObject({ type: 'refused', reason: 'bad-carry', message: expect.stringMatching(/128/) });
    expect(await w.ask({ type: 'carry-have', held: ['not an id'], acks: [] })).toMatchObject({ type: 'refused', reason: 'bad-carry' });
  });

  it(`limits a peer to ${MAX_CARRY_FRAMES_PER_MINUTE} carry frames per minute and audits the excess once`, async () => {
    const w = await world();
    const s = await w.connect();
    for (let i = 0; i < MAX_CARRY_FRAMES_PER_MINUTE + 3; i++) s.send(buildCarryHave({ held: [], acks: [] }));
    const answers: any[] = [];
    for (let i = 0; i < MAX_CARRY_FRAMES_PER_MINUTE + 3; i++) answers.push(await s.next());
    expect(answers.slice(-3)).toMatchObject([{ reason: 'rate-limited' }, { reason: 'rate-limited' }, { reason: 'rate-limited' }]);
    expect(w.audit.filter((e) => e['event'] === 'carry-frame-rate-limited')).toHaveLength(1);
  });
});

describe('carry-want', () => {
  it('hands a held document back byte for byte', async () => {
    const w = await world();
    const doc = w.sign();
    w.store.put(doc, { adminPublicKey: w.admin.publicKey, now: NOW });
    const answer = await w.ask(buildCarryWant(doc.body.id));
    expect(answer.type).toBe('carry-doc');
    expect(JSON.stringify(answer.document)).toBe(JSON.stringify(doc));
  });

  it('refuses an id it does not hold, naming the cause', async () => {
    const w = await world();
    expect(await w.ask(buildCarryWant(documentId('nothing')))).toMatchObject({ type: 'refused', reason: 'unknown-document', message: expect.stringMatching(/not held/) });
  });

  it('never serves the document of a revoked addressee', async () => {
    const w = await world({ revokedAddressees: [D] });
    const doc = w.sign();
    w.store.put(doc, { adminPublicKey: w.admin.publicKey, now: NOW });
    expect(await w.ask(buildCarryWant(doc.body.id))).toMatchObject({ type: 'refused', reason: 'unknown-document' });
  });

  it('is refused before the hello', async () => {
    const w = await world();
    expect(await w.ask(buildCarryWant(documentId('x')), false)).toMatchObject({ type: 'refused', reason: 'carry-before-hello' });
  });
});

describe('carry-ack', () => {
  it('drops the copy on a verified signed ack, silently', async () => {
    const w = await world();
    const doc = w.sign();
    w.store.put(doc, { adminPublicKey: w.admin.publicKey, now: NOW });
    const s = await w.connect();
    s.send(buildCarryAckFrame([w.ackOf(doc)]));
    // a probe: the answer of the next frame proves the ack was processed first
    s.send(buildCarryHave({ held: [], acks: [] }));
    expect(await s.next()).toMatchObject({ type: 'carry-have' });
    expect(w.store.has(doc.body.id)).toBe(false);
    expect(w.audit.find((e) => e['event'] === 'carry-ack')).toMatchObject({ source: A, dropped: 1 });
  });

  it('a forged ack (not signed by the addressee) changes nothing and is said', async () => {
    const w = await world();
    const doc = w.sign();
    w.store.put(doc, { adminPublicKey: w.admin.publicKey, now: NOW });
    const forged = buildCarryAck({ id: doc.body.id, to: D, outcome: 'installed', exp: doc.body.expiresAt }, generateSigningKeyPair().privateKeyPkcs8);
    const s = await w.connect();
    s.send(buildCarryAckFrame([forged]));
    s.send(buildCarryHave({ held: [], acks: [] }));
    await s.next();
    expect(w.store.has(doc.body.id)).toBe(true);
    expect(w.audit.find((e) => e['event'] === 'carry-ack')).toMatchObject({ dropped: 0, ignored: 1 });
  });

  it('a malformed frame (an empty list, a refusal outcome) is refused as bad-carry', async () => {
    const w = await world();
    expect(await w.ask({ type: 'carry-ack', acks: [] })).toMatchObject({ type: 'refused', reason: 'bad-carry' });
    expect(await w.ask({ type: 'carry-ack', acks: [{ v: 1, id: documentId('x'), to: D, outcome: 'refused', exp: NOW, sig: 'x' }] })).toMatchObject({ type: 'refused', reason: 'bad-carry' });
  });

  it('is refused before the hello', async () => {
    const w = await world();
    expect(await w.ask(buildCarryAckFrame([w.ackOf(w.sign())]), false)).toMatchObject({ type: 'refused', reason: 'carry-before-hello' });
  });
});

describe('carry-put is answered with carry-stored', () => {
  it('stored, then duplicate, and the holder tells the scheduler once (a stored document dials its addressee)', async () => {
    const w = await world();
    const doc = w.sign();
    const s = await w.connect();
    s.send(buildCarryPut(doc));
    expect(await s.next()).toEqual({ type: 'carry-stored', id: doc.body.id, status: 'stored' });
    s.send(buildCarryPut(doc));
    expect(await s.next()).toEqual({ type: 'carry-stored', id: doc.body.id, status: 'duplicate' });
    expect(w.stored).toEqual([D]);
  });

  it('refused by the store: carry-stored refused with the reason and the message', async () => {
    const w = await world();
    const doc = w.sign();
    const other = w.sign({ sealed: 'b3RoZXI' });
    const s = await w.connect();
    s.send(buildCarryPut(doc));
    await s.next();
    s.send(buildCarryPut(other));
    expect(await s.next()).toMatchObject({ type: 'carry-stored', id: doc.body.id, status: 'refused', reason: 'id-conflict', message: expect.stringMatching(/different bytes/) });
  });

  it('a document that fails its envelope check without a usable id is a plain refusal', async () => {
    const w = await world();
    const bad = w.sign();
    (bad.body as { id: string }).id = 'short';
    expect(await w.ask(buildCarryPut(bad))).toMatchObject({ type: 'refused' });
  });

  it('for THIS machine: applied, answered stored (installed) and a signed ack is kept and offered', async () => {
    const w = await world();
    const doc = w.sign({ to: B });
    const s = await w.connect();
    s.send(buildCarryPut(doc));
    expect(await s.next()).toEqual({ type: 'carry-stored', id: doc.body.id, status: 'stored' });
    expect(w.stored).toEqual([]);
    expect(w.store.count()).toBe(0);
    const [ack] = w.store.acks();
    expect(ack).toMatchObject({ id: doc.body.id, to: B, outcome: 'installed' });
    expect(verifyCarryAck(ack, (u) => (u === B ? w.b.publicKey : undefined)).status).toBe('verified');
    s.send(buildCarryHave({ held: [], acks: [] }));
    expect(((await s.next()) as { acks: unknown[] }).acks).toHaveLength(1);
  });

  it('for THIS machine, refused by the applier: carry-stored refused with the typed reason, no ack', async () => {
    const w = await world({ apply: (doc) => ({ status: 'deferred', reason: 'not-yet-valid', kind: 'policy', id: (doc as SignedDocument).body.id, message: 'the document starts later' }) });
    const doc = w.sign({ to: B });
    expect(await w.ask(buildCarryPut(doc))).toMatchObject({ type: 'carry-stored', id: doc.body.id, status: 'refused', reason: 'not-yet-valid' });
    expect(w.store.acks()).toEqual([]);
  });

  it('with the switch off: another machine document is refused not-a-carrier with the fix, one for this machine is still applied', async () => {
    const w = await world({ hold: false });
    const doc = w.sign();
    expect(await w.ask(buildCarryPut(doc))).toMatchObject({ type: 'carry-stored', id: doc.body.id, status: 'refused', reason: 'not-a-carrier', message: expect.stringMatching(/machine carry on/) });
    expect(w.store.count()).toBe(0);
    expect(await w.ask(buildCarryPut(w.sign({ to: B, id: documentId('f:own') })))).toMatchObject({ status: 'stored' });
  });

  it('an oversized frame is still a plain refusal', async () => {
    const w = await world();
    expect(await w.ask(buildCarryPut(w.sign({ sealed: 'A'.repeat(CARRY_PUT_FRAME_BYTES) })))).toMatchObject({ type: 'refused', reason: expect.stringMatching(/bad-carry/) });
  });
});

describe('deliver-document by a holder (the addressee side)', () => {
  it('records a signed ack that the holder collects with its next carry-have', async () => {
    const w = await world();
    const doc = w.sign({ to: B });
    const s = await w.connect();
    s.send(buildDeliverDocument(doc));
    expect(await s.next()).toMatchObject({ type: 'deliver-ack', outcome: 'installed' });
    s.send(buildCarryHave({ held: [], acks: [] }));
    const have = (await s.next()) as { acks: Array<Record<string, unknown>> };
    expect(have.acks).toHaveLength(1);
    expect(have.acks[0]).toMatchObject({ id: doc.body.id, to: B });
  });
});
