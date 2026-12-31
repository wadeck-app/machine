import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateSigningKeyPair, type Json } from '@wadeck-app/machine-core';
import { connectToPeer, type PeerSession } from '@wadeck-app/machine-transport';
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_BLOB_GETS_PER_MINUTE, startPeerListener, type PeerServiceDeps } from '../peerService.js';
import { createBlobFetcher } from './blobFetch.js';
import { BlobStore } from './blobStore.js';

const CLIENT = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const NOW = 1_800_000_000;

const closers: Array<() => void> = [];
afterEach(() => {
  while (closers.length > 0) closers.pop()?.();
});

const sha = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex');

function dir(): string {
  const d = mkdtempSync(join(tmpdir(), 'blob-fetch-'));
  closers.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

function holderStore(data: Buffer): BlobStore {
  const d = dir();
  const source = join(d, 'source');
  writeFileSync(source, data);
  const store = new BlobStore(d, () => NOW);
  store.ingest(source);
  return store;
}

/** A real listener on loopback serving `blobs`, and a way to connect to it as the registered client. */
async function holder(blobs: PeerServiceDeps['blobs'], over: { revoked?: () => boolean; maxFrameBytes?: number } = {}) {
  const client = generateSigningKeyPair();
  const server = generateSigningKeyPair();
  const secret = randomBytes(32);
  const audit: Array<Record<string, Json>> = [];
  const listener = await startPeerListener(
    {
      self: { uuid: '9c5d1e2f-3a4b-4c6d-8e7f-abcdef012345', name: 'holder', createdAt: '', identity: server },
      directory: { lookup: (key) => (key === client.publicKey && over.revoked?.() !== true ? { peerId: CLIENT, name: 'client', pairSecret: secret } : undefined) },
      policy: () => undefined,
      usage: { count: () => 0, record: () => undefined },
      audit: { write: (e) => void audit.push(e) },
      now: () => NOW,
      ...(blobs === undefined ? {} : { blobs }),
    },
    { host: '127.0.0.1', port: 0 },
  );
  closers.push(() => listener.close());
  const connect = async (identity = client): Promise<PeerSession> => {
    const session = await connectToPeer({ identity, host: '127.0.0.1', port: listener.port, expectedPeerPublicKey: server.publicKey, pairSecret: secret });
    closers.push(() => session.close());
    return session;
  };
  return { connect, audit };
}

function fetcher(connects: Record<string, () => Promise<PeerSession>>) {
  const store = new BlobStore(dir(), () => NOW);
  const audit: Array<Record<string, Json>> = [];
  const logs: string[] = [];
  const offsets: number[] = [];
  const f = createBlobFetcher({
    store,
    connect: async (uuid) => {
      const session = await (connects[uuid] as () => Promise<PeerSession>)();
      return {
        ...session,
        send: (m: unknown) => {
          offsets.push((m as { offset: number }).offset);
          session.send(m);
        },
        next: () => session.next(),
        close: () => session.close(),
      } as PeerSession;
    },
    sweep: () => undefined,
    audit: (e) => void audit.push(e),
    log: (line) => void logs.push(line),
  });
  const declare = (data: Buffer): { sha256: string; size: number } => {
    const file = { sha256: sha(data), size: data.length };
    store.addRef(file.sha256, file.size, { index: 1, at: NOW });
    return file;
  };
  return { f, store, audit, logs, offsets, declare };
}

const holders = (...names: string[]) => names.map((n) => ({ uuid: n, name: n }));

describe('serving blobs (peer side)', () => {
  it('serves a 10 MiB file in chunks under the frame cap, and audits it once without name or content', async () => {
    const data = randomBytes(10 * 1024 * 1024);
    const h = await holder(holderStore(data));
    const c = fetcher({ h: () => h.connect() });
    const file = c.declare(data);
    const r = await c.f.fetch(file, holders('h'));
    expect(r.ok).toBe(true);
    expect(sha(readFileSync(c.store.path(file.sha256)))).toBe(file.sha256);
    expect(c.offsets).toHaveLength(20);
    expect(h.audit.filter((e) => e['event'] === 'attachment-served')).toEqual([{ ts: expect.any(String), event: 'attachment-served', source: CLIENT, sha256: file.sha256, size: file.size }]);
    expect(c.audit).toEqual([{ event: 'attachment-fetched', source: 'h', sha256: file.sha256, size: file.size }]);
  });

  it('copies a file of 0 bytes', async () => {
    const data = Buffer.alloc(0);
    const h = await holder(holderStore(data));
    const c = fetcher({ h: () => h.connect() });
    const file = c.declare(data);
    expect((await c.f.fetch(file, holders('h'))).ok).toBe(true);
    expect(c.store.has(file.sha256)).toBe(true);
  });

  it('answers blob-absent for a hash that is not in its index', async () => {
    const h = await holder(holderStore(Buffer.from('other')));
    const session = await h.connect();
    session.send({ type: 'blob-get', v: 1, sha256: 'a'.repeat(64), offset: 0 });
    expect(await session.next()).toEqual({ type: 'blob-absent', v: 1, sha256: 'a'.repeat(64) });
  });

  it('refuses a traversal string as sha256', async () => {
    const h = await holder(holderStore(Buffer.from('x')));
    const session = await h.connect();
    session.send({ type: 'blob-get', v: 1, sha256: '../../_secrets_/identity', offset: 0 });
    expect(await session.next()).toMatchObject({ type: 'refused', reason: 'bad-blob' });
  });

  it('refuses an unknown key at the handshake and a revoked peer on its next frame', async () => {
    let revoked = false;
    const data = Buffer.from('secret bytes');
    const h = await holder(holderStore(data), { revoked: () => revoked });
    await expect(h.connect(generateSigningKeyPair())).rejects.toThrow();
    const session = await h.connect();
    revoked = true;
    session.send({ type: 'blob-get', v: 1, sha256: sha(data), offset: 0 });
    expect(await session.next()).toMatchObject({ type: 'refused', reason: 'peer-revoked' });
  });

  it('limits blob-get per peer and minute', async () => {
    const h = await holder(holderStore(Buffer.from('x')));
    const session = await h.connect();
    let last: unknown;
    for (let i = 0; i <= MAX_BLOB_GETS_PER_MINUTE; i++) {
      session.send({ type: 'blob-get', v: 1, sha256: 'a'.repeat(64), offset: 0 });
      last = await session.next();
    }
    expect(last).toMatchObject({ type: 'refused', reason: 'rate-limited' });
  });
});

describe('fetching blobs (client side)', () => {
  it('resumes from the bytes already received', async () => {
    const data = randomBytes(1024 * 1024);
    const h = await holder(holderStore(data));
    const c = fetcher({ h: () => h.connect() });
    const file = c.declare(data);
    c.store.writeChunk(file.sha256, 0, data.subarray(0, 700_000));
    expect((await c.f.fetch(file, holders('h'))).ok).toBe(true);
    expect(c.offsets).toEqual([700_000]);
  });

  it('starts over with the same holder when a part left from before is corrupt', async () => {
    const data = randomBytes(1000);
    const h = await holder(holderStore(data));
    const c = fetcher({ h: () => h.connect() });
    const file = c.declare(data);
    c.store.writeChunk(file.sha256, 0, Buffer.alloc(10));
    expect((await c.f.fetch(file, holders('h'))).ok).toBe(true);
    expect(c.offsets).toEqual([10, 0]);
  });

  it('rejects altered bytes, audits it and takes the file from the next holder', async () => {
    const data = randomBytes(5000);
    const altered = Buffer.from(data);
    altered[0] = (altered[0] as number) ^ 1;
    const bad = await holder({ readChunk: (_s, offset) => ({ size: altered.length, data: altered.subarray(offset) }) });
    const good = await holder(holderStore(data));
    const c = fetcher({ bad: () => bad.connect(), good: () => good.connect() });
    const file = c.declare(data);
    const r = await c.f.fetch(file, holders('bad', 'good'));
    expect(r.ok).toBe(true);
    expect(c.audit.map((e) => [e['event'], e['source']])).toEqual([
      ['attachment-rejected', 'bad'],
      ['attachment-fetched', 'good'],
    ]);
    expect(c.logs.join('\n')).toContain('bad');
  });

  it('rejects a holder that announces another size, and writes nothing', async () => {
    const data = randomBytes(100);
    const bad = await holder({ readChunk: () => ({ size: 101, data: randomBytes(101) }) });
    const c = fetcher({ bad: () => bad.connect() });
    const file = c.declare(data);
    const r = await c.f.fetch(file, holders('bad'));
    expect(r).toMatchObject({ ok: false, answers: [{ uuid: 'bad', answer: 'unreachable' }] });
    expect(c.store.partOffset(file.sha256)).toBe(0);
    expect(existsSync(c.store.path(file.sha256))).toBe(false);
  });

  it('tells absent, unreachable and older build apart', async () => {
    const data = Buffer.from('wanted');
    const older = await holder(undefined);
    const empty = await holder(holderStore(Buffer.from('other')));
    const c = fetcher({ older: () => older.connect(), empty: () => empty.connect(), off: () => Promise.reject(new Error('no route')) });
    const file = c.declare(data);
    const r = await c.f.fetch(file, holders('older', 'off', 'empty'));
    expect(r.ok).toBe(false);
    expect(r.answers.map((a) => a.answer)).toEqual(['unknown-message', 'unreachable', 'absent']);
    expect(r.answers[0]?.detail).toContain('machine cli update');
    expect(r.answers[1]?.detail).toContain('no route');
  });

  it('gives up on a holder that does not answer a chunk in time', async () => {
    let closed = false;
    const silent: PeerSession = { send: () => undefined, next: () => new Promise(() => undefined), close: () => void (closed = true) } as unknown as PeerSession;
    const store = new BlobStore(dir(), () => NOW);
    store.addRef('a'.repeat(64), 1, { index: 1, at: NOW });
    const f = createBlobFetcher({ store, connect: async () => silent, sweep: () => undefined, audit: () => undefined, log: () => undefined, chunkTimeoutMs: 20 });
    const r = await f.fetch({ sha256: 'a'.repeat(64), size: 1 }, holders('h'));
    expect(r.answers[0]).toMatchObject({ answer: 'unreachable' });
    expect(closed).toBe(true);
  });

  it('runs one fetch at a time and sweeps before each', async () => {
    const order: string[] = [];
    const data = [Buffer.from('one'), Buffer.from('two')];
    const h = await holder(holderStore(data[0] as Buffer));
    const store = new BlobStore(dir(), () => NOW);
    const files = data.map((d) => ({ sha256: sha(d), size: d.length }));
    for (const x of files) store.addRef(x.sha256, x.size, { index: 1, at: NOW });
    const f = createBlobFetcher({
      store,
      connect: async () => {
        order.push('connect');
        return h.connect();
      },
      sweep: () => void order.push('sweep'),
      audit: () => void order.push('done'),
      log: () => undefined,
    });
    await Promise.all([f.fetch(files[0]!, holders('h')), f.fetch(files[1]!, holders('h'))]);
    expect(order).toEqual(['sweep', 'connect', 'done', 'sweep', 'connect']);
  });
});
