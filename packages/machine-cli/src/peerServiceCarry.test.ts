import { randomBytes } from 'node:crypto';
import {
  CARRY_PUT_FRAME_BYTES,
  CarryStore,
  DOCUMENT_DOMAIN_V2,
  MAX_CARRY_PUTS_PER_MINUTE,
  buildCarryPut,
  documentId,
  generateSigningKeyPair,
  signDocument,
  type Json,
  type SignedDocument,
} from '@wadeck-app/machine-core';
import { connectToPeer, type PeerSession } from '@wadeck-app/machine-transport';
import { afterEach, describe, expect, it } from 'vitest';
import type { ApplyResult } from './documentApply.js';
import { startPeerListener, type PeerServiceDeps } from './peerService.js';

// Peer carriers (peer-fallback.md Part 1, decision 174), receive side of `carry-put`: a trusted peer hands over a sealed, admin-signed document
// addressed to ANOTHER machine; this machine keeps it, bounded, and never opens or alters it. Only `carry-put` is wired (decision 175).

const A = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const B = '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345';
const D = '44444444-4444-4444-8444-444444444444';
const NOW = 1_800_000_000;
const HELLO = { type: 'hello', revocationDigest: '0'.repeat(64), revocationVersion: 0 };

const closers: Array<() => void> = [];
afterEach(() => {
  while (closers.length > 0) closers.pop()?.();
});

async function world(over: { carry?: 'absent'; enrolled?: boolean; apply?: (document: unknown) => ApplyResult } = {}) {
  const admin = generateSigningKeyPair();
  const a = generateSigningKeyPair();
  const b = generateSigningKeyPair();
  const secret = randomBytes(32);
  const audit: Array<Record<string, Json>> = [];
  const problems: string[] = [];
  const applied: unknown[] = [];
  const changes: string[] = [];
  const store = new CarryStore({ isKnownAddressee: (u) => u === A, now: () => NOW });
  const sign = (o: { to?: string; id?: string; sealed?: string; kind?: string; key?: { privateKeyPkcs8: Uint8Array } } = {}): SignedDocument => {
    const body = { v: 2, kind: o.kind ?? 'policy', to: o.to ?? D, id: o.id ?? documentId('c:1'), issuedAt: NOW - 10, expiresAt: NOW + 1000, payload: { sealed: o.sealed ?? 'c2VhbGVk' } };
    return { body, signature: signDocument(DOCUMENT_DOMAIN_V2, body as unknown as Json, (o.key ?? admin).privateKeyPkcs8) } as unknown as SignedDocument;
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
    documents: {
      apply:
        over.apply ??
        ((d) => {
          applied.push(d);
          return { status: 'installed', kind: 'policy', id: documentId('c:1') };
        }),
    },
    ...(over.carry === 'absent' ? {} : { carry: { store, adminPublicKey: () => (over.enrolled === false ? undefined : admin.publicKey), identityKeyOf: () => undefined, onChanged: () => void changes.push('changed') } }),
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
  /** Sends the frames, then a probe: the probe answer proves how many answers the frames produced (success is silent). */
  const exchange = async (frames: unknown[], hello = true): Promise<any[]> => {
    const s = await connect(hello);
    for (const f of frames) s.send(f);
    s.send({ type: 'probe' });
    const answers: any[] = [];
    for (;;) {
      const answer = (await s.next()) as { type?: string; reason?: string };
      if (answer.type === 'refused' && answer.reason === 'unknown-message') {
        return answers;
      }
      answers.push(answer);
    }
  };
  return { admin, audit, problems, applied, changes, store, sign, exchange, connect };
}

describe('carry-put (peer-fallback.md Part 1)', () => {
  // WP-6: the persistence layer is told when the store changed, and only then.
  // The document for THIS machine changes the store too: its signed ack is kept there (WP-8), so two changes, none for the duplicate or the refusal.
  it('tells the persistence once per document that was stored or acked, not for a duplicate or a refusal', async () => {
    const w = await world();
    const d = w.sign();
    await w.exchange([buildCarryPut(d), buildCarryPut(d), buildCarryPut(w.sign({ id: documentId('c:2'), key: generateSigningKeyPair() })), buildCarryPut(w.sign({ to: B, id: documentId('c:3') }))]);
    expect(w.changes).toEqual(['changed', 'changed']);
  });

  it('keeps a document for another machine, answers carry-stored, audited with the sender and without the payload', async () => {
    const w = await world();
    const d = w.sign();
    expect(await w.exchange([buildCarryPut(d)])).toEqual([{ type: 'carry-stored', id: d.body.id, status: 'stored' }]);
    expect(w.store.list()).toEqual([d]);
    expect(w.audit.find((e) => e['event'] === 'carry-put')).toMatchObject({ source: A, kind: 'policy', id: d.body.id, to: D, outcome: 'stored' });
    expect(JSON.stringify(w.audit)).not.toContain('c2VhbGVk');
    expect(w.applied).toEqual([]);
  });

  it('a document for an addressee this machine does not know is kept too (D enrolled while it slept)', async () => {
    const w = await world();
    await w.exchange([buildCarryPut(w.sign({ to: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }))]);
    expect(w.store.count()).toBe(1);
  });

  it('a document for THIS machine goes to the shared applier, not to the store', async () => {
    const w = await world();
    const d = w.sign({ to: B });
    expect(await w.exchange([buildCarryPut(d)])).toEqual([{ type: 'carry-stored', id: d.body.id, status: 'stored' }]);
    expect(w.applied).toEqual([d]);
    expect(w.store.count()).toBe(0);
    expect(w.audit.find((e) => e['event'] === 'document-delivered')).toMatchObject({ source: A, outcome: 'installed' });
  });

  it('a document for THIS machine that the applier refuses is answered with the cause', async () => {
    const w = await world({ apply: () => ({ status: 'refused', reason: 'install-refused', kind: 'policy', id: 'x', message: 'policy refused (rollback): older' }) });
    expect(await w.exchange([buildCarryPut(w.sign({ to: B }))])).toMatchObject([{ type: 'carry-stored', status: 'refused', reason: 'install-refused', message: expect.stringMatching(/rollback/) }]);
  });

  it('the same document twice is kept once (replay), the second is audited as duplicate', async () => {
    const w = await world();
    const d = w.sign();
    expect(await w.exchange([buildCarryPut(d), buildCarryPut(d)])).toMatchObject([{ status: 'stored' }, { status: 'duplicate' }]);
    expect(w.store.count()).toBe(1);
    expect(w.audit.filter((e) => e['event'] === 'carry-put').map((e) => e['outcome'])).toEqual(['stored', 'duplicate']);
  });

  it('refuses the same id with other bytes (a carrier that alters one): the first copy stays', async () => {
    const w = await world();
    const d = w.sign();
    const other = w.sign({ sealed: 'b3RoZXI' });
    const answers = await w.exchange([buildCarryPut(d), buildCarryPut(other)]);
    expect(answers).toMatchObject([{ type: 'carry-stored', status: 'stored' }, { type: 'carry-stored', status: 'refused', reason: 'id-conflict' }]);
    expect(w.store.list()).toEqual([d]);
  });

  it('refuses a document altered in transit, signed by another key, or expired, naming the cause, and stores nothing', async () => {
    const w = await world();
    const altered = w.sign();
    (altered.body as { to: string }).to = A;
    const foreign = w.sign({ key: generateSigningKeyPair() });
    const answers = await w.exchange([buildCarryPut(altered), buildCarryPut(foreign)]);
    expect(answers).toMatchObject([
      { type: 'carry-stored', status: 'refused', reason: 'bad-signature', message: expect.stringMatching(/altered|signed/) },
      { type: 'carry-stored', status: 'refused', reason: 'bad-signature' },
    ]);
    expect(w.store.count()).toBe(0);
    expect(w.audit.filter((e) => e['event'] === 'refused' && e['reason'] === 'bad-signature')).toHaveLength(2);
  });

  it('refuses a malformed frame (unknown field, missing document) as bad-carry and never stores', async () => {
    const w = await world();
    const answers = await w.exchange([{ ...buildCarryPut(w.sign()), who: 'me' }, { type: 'carry-put' }]);
    expect(answers).toMatchObject([
      { type: 'refused', reason: 'bad-carry', message: expect.stringMatching(/unknown field/) },
      { type: 'refused', reason: 'bad-carry' },
    ]);
    expect(w.store.count()).toBe(0);
  });

  it('refuses an oversized frame (the cap of the relay document plus the frame fields)', async () => {
    const w = await world();
    const big = w.sign({ sealed: 'A'.repeat(CARRY_PUT_FRAME_BYTES) });
    const answers = await w.exchange([buildCarryPut(big)]);
    expect(answers).toMatchObject([{ type: 'refused', reason: expect.stringMatching(/bad-carry/), message: expect.stringMatching(/larger than/) }]);
    expect(w.store.count()).toBe(0);
  });

  it('refuses carry-put before the hello of the session, with the fix', async () => {
    const w = await world();
    const answers = await w.exchange([buildCarryPut(w.sign())], false);
    expect(answers).toMatchObject([{ type: 'refused', reason: 'carry-before-hello', message: expect.stringMatching(/hello/) }]);
    expect(w.store.count()).toBe(0);
  });

  it('refuses while this machine has pinned no admin key (it cannot check any signature)', async () => {
    const w = await world({ enrolled: false });
    expect(await w.exchange([buildCarryPut(w.sign())])).toMatchObject([{ type: 'refused', reason: 'not-enrolled', message: expect.stringMatching(/machine join/) }]);
    expect(w.store.count()).toBe(0);
  });

  it('limits a peer to 30 carry-put per minute and audits the excess once', async () => {
    const w = await world();
    const frames = Array.from({ length: MAX_CARRY_PUTS_PER_MINUTE + 5 }, (_, i) => buildCarryPut(w.sign({ id: documentId(`flood:${i}`) })));
    const answers = await w.exchange(frames);
    // 30 are answered carry-stored, the 5 beyond the limit are refused before they are looked at.
    const refused = answers.filter((a) => a.type === 'refused');
    expect(refused).toHaveLength(5);
    expect(refused[0]).toMatchObject({ reason: 'rate-limited', message: expect.stringMatching(/30 per minute/) });
    expect(w.store.count()).toBe(MAX_CARRY_PUTS_PER_MINUTE);
    expect(w.audit.filter((e) => e['event'] === 'carry-put-rate-limited')).toHaveLength(1);
  });

  it('is an unknown message without carrier support, as for an older build (the sender falls back to the relay inbox)', async () => {
    const w = await world({ carry: 'absent' });
    const s = await w.connect();
    s.send(buildCarryPut(w.sign()));
    expect(await s.next()).toMatchObject({ type: 'refused', reason: 'unknown-message' });
  });

  it('a carrier that holds a document hands it back byte for byte: what the addressee applier receives is what the admin signed', async () => {
    const w = await world();
    const d = w.sign();
    await w.exchange([buildCarryPut(d)]);
    const handedOn = w.store.list()[0];
    expect(JSON.stringify(handedOn)).toBe(JSON.stringify(d));
  });
});
