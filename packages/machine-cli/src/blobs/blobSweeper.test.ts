import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ActorMessage, Json } from '@wadeck-app/machine-core';
import { afterEach, describe, expect, it } from 'vitest';
import { writeActorState } from '../log/actorStore.js';
import { DEFAULT_LOG_SETTINGS, type LogSettings } from '../log/logSettings.js';
import { FilePendingStore, type PendingRecord } from '../log/logStores.js';
import { createBlobSweeper } from './blobSweeper.js';
import { BlobStore } from './blobStore.js';

const PEER = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const PEER2 = '8d6e2f30-4b5c-4d7e-9f80-bcdef0123456';
const NOW = 1_800_000_000;

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

/** A machine with one file of index 3 in its store, whose log applied up to 3. */
function machine(options: { peers?: string[]; settings?: Partial<LogSettings> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'blob-sweep-'));
  dirs.push(dir);
  const source = join(dir, 'source');
  writeFileSync(source, 'content');
  const store = new BlobStore(dir, () => NOW);
  const file = store.ingest(source);
  store.addRef(file.sha256, file.size, { index: 3, at: NOW });
  const applied = () => 3;
  const peers = options.peers ?? [PEER];
  const audit: Array<Record<string, Json>> = [];
  const logs: string[] = [];
  const sweeper = createBlobSweeper({ configDir: dir, store, applied, peers: () => peers, settings: () => ({ ...DEFAULT_LOG_SETTINGS, ...options.settings }), audit: (e) => void audit.push(e), log: (l) => void logs.push(l) });
  return { dir, store, file, sweeper, audit, logs, peers };
}

const queue = (dir: string, items: ActorMessage[]): void =>
  writeActorState(dir, { v: 1, actor: 'task', lastIndex: 3, items, head: { phase: 'queued', attempts: 0, interrupted: 0, redelivery: false } });

const message = (sha256: string): ActorMessage => ({ id: 'p1', index: 3, command: 'x', at: NOW, author: PEER, catchup: false, attachments: [{ name: 'a.txt', size: 7, sha256 }] });

describe('attachment sweep', () => {
  it('keeps a file while a peer was never heard from, and deletes it once every peer reports done', () => {
    const m = machine();
    m.sweeper.sweep();
    expect(m.store.has(m.file.sha256)).toBe(true);
    m.sweeper.peerDone(PEER, 3);
    expect(m.store.has(m.file.sha256)).toBe(false);
    expect(m.audit).toEqual([{ event: 'attachment-purged', sha256: m.file.sha256, size: 7, reason: 'done' }]);
  });

  it('counts every peer, and stops counting one that is revoked', () => {
    const m = machine({ peers: [PEER, PEER2] });
    m.sweeper.peerDone(PEER, 3);
    expect(m.store.has(m.file.sha256)).toBe(true);
    m.peers.splice(1, 1);
    m.sweeper.sweep();
    expect(m.store.has(m.file.sha256)).toBe(false);
  });

  it('keeps the done of each peer across a restart', () => {
    const m = machine({ peers: [PEER, PEER2] });
    m.sweeper.peerDone(PEER, 3);
    const again = createBlobSweeper({ configDir: m.dir, store: m.store, applied: () => 3, peers: () => [PEER, PEER2], settings: () => DEFAULT_LOG_SETTINGS, audit: () => undefined, log: () => undefined });
    again.peerDone(PEER2, 3);
    expect(m.store.has(m.file.sha256)).toBe(false);
  });

  it('pins a file of a queued message and reports done below it', () => {
    const m = machine({ peers: [] });
    queue(m.dir, [message(m.file.sha256)]);
    m.sweeper.sweep();
    expect(m.store.has(m.file.sha256)).toBe(true);
    expect(m.sweeper.done(3)).toBe(2);
    queue(m.dir, []);
    expect(m.sweeper.done(3)).toBe(3);
    m.sweeper.sweep();
    expect(m.store.has(m.file.sha256)).toBe(false);
  });

  it('pins a file of a submit not yet applied, not of one that failed', () => {
    const m = machine({ peers: [] });
    const record = (state: PendingRecord['state']): PendingRecord => ({ proposalId: 'p2', state, attempts: 0, command: { proposalId: 'p2', topic: 'cmd', args: { text: 'x', actor: 'task', attachments: [{ name: 'a.txt', size: 7, sha256: m.file.sha256 }] } } as never });
    new FilePendingStore(m.dir).write([record('pending')]);
    m.sweeper.sweep();
    expect(m.store.has(m.file.sha256)).toBe(true);
    new FilePendingStore(m.dir).write([record('failed')]);
    m.sweeper.sweep();
    expect(m.store.has(m.file.sha256)).toBe(false);
  });

  it('deletes nothing and reports done 0, loudly, when a queue file cannot be read', () => {
    const m = machine({ peers: [] });
    mkdirSync(join(m.dir, 'actors'));
    writeFileSync(join(m.dir, 'actors', 'task.json'), 'garbage');
    m.sweeper.sweep();
    expect(m.store.has(m.file.sha256)).toBe(true);
    expect(m.sweeper.done(3)).toBe(0);
    expect(m.logs.join('\n')).toContain('task.json');
  });

  it('stops the start on a corrupt index, naming it', () => {
    const m = machine();
    writeFileSync(join(m.dir, 'blobs', 'index.json'), 'garbage');
    expect(() => m.sweeper.start()).toThrow(/index\.json/);
  });

  it('keeps the files of a submit in progress until it is released', () => {
    const m = machine({ peers: [], settings: { attachmentStoreMaxBytes: 0 } });
    const release = m.sweeper.hold([m.file.sha256]);
    m.sweeper.sweep();
    expect(m.store.has(m.file.sha256)).toBe(true);
    release();
    m.sweeper.sweep();
    expect(m.store.has(m.file.sha256)).toBe(false);
  });

  describe('room', () => {
    const wanted = { sha256: 'b'.repeat(64), size: 8 };
    const of = (id: string, index: number, file: { sha256: string; size: number }): ActorMessage => ({ ...message(file.sha256), id, index, attachments: [{ name: 'a.txt', size: file.size, sha256: file.sha256 }] });
    const put = (dir: string, actor: string, items: ActorMessage[]): void =>
      writeActorState(dir, { v: 1, actor, lastIndex: 9, items, head: { phase: 'queued', attempts: 0, interrupted: 0, redelivery: false } });
    const full = () => machine({ peers: [], settings: { attachmentStoreMaxBytes: 10 } });

    it('the head of a queue takes the room of a queued message that waits behind another head', () => {
      const m = full();
      put(m.dir, 'other', [of('o1', 1, { sha256: 'c'.repeat(64), size: 1 }), of('o2', 2, m.file)]);
      put(m.dir, 'task', [of('p4', 4, wanted)]);
      m.store.addRef(wanted.sha256, wanted.size, { index: 4, at: NOW });
      expect(m.sweeper.makeRoom([wanted], { actor: 'task' })).toEqual({ ok: true });
      expect(m.store.has(m.file.sha256)).toBe(false);
    });

    it('anything else never takes the room of a queued file', () => {
      const m = full();
      put(m.dir, 'other', [of('o1', 1, { sha256: 'c'.repeat(64), size: 1 }), of('o2', 2, m.file)]);
      expect(m.sweeper.makeRoom([wanted])).toMatchObject({ ok: false, maxBytes: 10, incomingBytes: 8, holding: [{ actor: 'other', id: 'o1', bytes: 7 }] });
      expect(m.store.has(m.file.sha256)).toBe(true);
    });

    it('the complete files of another head are not taken: the queue that holds the room is named', () => {
      const m = full();
      put(m.dir, 'other', [of('o1', 1, m.file)]);
      put(m.dir, 'task', [of('p4', 4, wanted)]);
      expect(m.sweeper.makeRoom([wanted], { actor: 'task' })).toMatchObject({ ok: false, holding: [{ actor: 'other', id: 'o1', bytes: 7 }] });
      expect(m.store.has(m.file.sha256)).toBe(true);
    });

    it('refuses files that alone are above the cap, evicting nothing', () => {
      const m = full();
      expect(m.sweeper.makeRoom([{ sha256: 'd'.repeat(64), size: 11 }])).toMatchObject({ ok: false, incomingBytes: 11, holding: [] });
      expect(m.store.has(m.file.sha256)).toBe(true);
    });
  });

  it('applies the size limit of the settings', () => {
    const m = machine({ settings: { attachmentStoreMaxBytes: 0 } });
    m.sweeper.start();
    expect(m.store.has(m.file.sha256)).toBe(false);
    expect(m.audit).toMatchObject([{ reason: 'size', sha256: createHash('sha256').update('content').digest('hex') }]);
  });
});
