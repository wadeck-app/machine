import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Json, PolicyBody, Shell } from '@wadeck-app/machine-core';
import { connectToPeer } from '@wadeck-app/machine-transport';
import { afterEach, describe, expect, it } from 'vitest';
import { createActorHost, mayDeliver, type ActorDaemonDeps } from '../log/actorDaemon.js';
import type { ActorHost } from '../log/actorHost.js';
import { updateActor } from '../log/actorStore.js';
import { cmdApplier } from '../log/cmdApplier.js';
import { distributeCommands, type DistributeWatchAnswer } from '../log/distributeCommands.js';
import { DISTRIBUTE_PROTOCOL as protocol } from '../log/distributeProtocol.js';
import { DEFAULT_LOG_SETTINGS } from '../log/logSettings.js';
import { makeTestCluster, type TestCluster } from '../log/logTestCluster.js';
import { startPeerListener } from '../peerService.js';
import { createBlobFeeder, type BlobFeeder } from './blobFeeder.js';
import { createBlobFetcher } from './blobFetch.js';
import { BlobStore } from './blobStore.js';
import { createBlobSubmit } from './blobSubmit.js';
import { createBlobSweeper } from './blobSweeper.js';

// Send with files on m1, apply on m2 with local paths: the real log, stores, peer channel on loopback and actor processes (attachments.md).

const SHELL: Shell = process.platform === 'win32' ? 'cmd' : 'sh';
/** Writes every delivery line to seen.jsonl, then applies it. */
const CHILD = `
const fs = require('fs');
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  for (const text of chunk.split('\\n').filter(Boolean)) {
    const line = JSON.parse(text);
    fs.appendFileSync(__dirname + '/seen.jsonl', text + '\\n');
    process.stdout.write(JSON.stringify({ v: 1, done: line.id, result: 'applied' }) + '\\n');
  }
});
`;

const sha = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex');

interface Line {
  id: string;
  attachments: Array<{ name: string; size: number; sha256: string; path: string }>;
}

interface Node {
  id: string;
  dir: string;
  store: BlobStore;
  sweeper: ReturnType<typeof createBlobSweeper>;
  host: ActorHost;
  feeder: BlobFeeder;
  audit: Array<Record<string, Json>>;
  /** Tests: the next fetches wait for it. */
  holdFetch: Promise<void>;
  seen: () => Line[];
}

const closers: Array<() => unknown> = [];
afterEach(async () => {
  while (closers.length > 0) await closers.pop()?.();
});

async function twoMachines(): Promise<{ c: TestCluster; m1: Node; m2: Node }> {
  const ids = ['m1', 'm2'];
  const nodes = new Map<string, Node>();
  const settings = () => DEFAULT_LOG_SETTINGS;
  const policy = (): PolicyBody => ({ v: 7, target: 'self', version: 1, baseVersion: 0, adminKeyId: 'k', issuedAt: 0, notBefore: 0, notAfter: 9e9, defaults: [{ shell: SHELL, command: 'task create', actor: 'task' }], peers: {} }) as unknown as PolicyBody;
  let c: TestCluster;
  for (const id of ids) {
    const dir = mkdtempSync(join(tmpdir(), `blob-e2e-${id}-`));
    closers.push(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, 'child.cjs'), CHILD);
    updateActor(dir, 'task', [process.execPath.replaceAll('\\', '/'), join(dir, 'child.cjs').replaceAll('\\', '/')]);
    const audit: Array<Record<string, Json>> = [];
    const store = new BlobStore(dir, () => c.clock.seconds);
    const sweeper = createBlobSweeper({ configDir: dir, store, applied: () => c.m(id).node.appliedUpTo(), peers: () => ids.filter((x) => x !== id), settings, audit: (e) => void audit.push(e), log: () => undefined });
    const seen = (): Line[] => {
      try {
        return readFileSync(join(dir, 'seen.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line);
      } catch {
        // the child did not receive anything yet
        return [];
      }
    };
    nodes.set(id, { id, dir, store, sweeper, audit, holdFetch: Promise.resolve(), seen } as unknown as Node);
  }
  const node = (id: string): Node => nodes.get(id)!;
  c = makeTestCluster(2, {
    reports: true,
    files: (id) => node(id).sweeper,
    extraAppliers: (id) => ({
      cmd: cmdApplier({
        configDir: node(id).dir, self: { uuid: id, name: id }, policy, policyMode: () => 'admin', usage: { count: () => 0, record: () => undefined }, audit: { write: () => undefined }, now: () => c.clock.seconds, nameOf: (u) => u, isKnownMachine: () => true, idempotent: () => false,
        blobs: node(id).store,
        actors: {
          enqueue: (actor, message) => {
            node(id).host.enqueue(actor, message);
            node(id).feeder.kick();
          },
        },
      }),
    }),
  });

  const keys = (id: string) => c.keys.get(id)!;
  const pairSecret = randomBytes(32);
  const ports = new Map<string, number>();
  for (const id of ids) {
    const other = ids.find((x) => x !== id)!;
    const listener = await startPeerListener(
      {
        self: { uuid: id, name: id, createdAt: '', identity: keys(id) },
        directory: { lookup: (key) => (key === keys(other).publicKey ? { peerId: other, name: other, pairSecret } : undefined) },
        policy: () => undefined,
        usage: { count: () => 0, record: () => undefined },
        audit: { write: (e) => void node(id).audit.push(e) },
        now: () => c.clock.seconds,
        blobs: node(id).store,
      },
      { host: '127.0.0.1', port: 0 },
    );
    closers.push(() => listener.close());
    ports.set(id, listener.port);
  }

  for (const id of ids) {
    const n = node(id);
    const write = (e: Record<string, Json>): void => void n.audit.push(e);
    const daemon: ActorDaemonDeps = {
      configDir: n.dir,
      self: { name: id },
      policy,
      policyMode: () => 'admin',
      usage: { count: () => 0, record: () => undefined },
      audit: { write },
      now: () => c.clock.seconds,
      settle: (proposalId, outcome) => c.m(id).node.settleDeferred(proposalId, outcome),
      log: () => undefined,
      files: { gate: (actor, message) => n.feeder.gate(actor, message) },
      onRemoved: () => n.feeder.kick(),
    };
    n.host = createActorHost(daemon);
    const fetcher = createBlobFetcher({
      store: n.store,
      connect: async (uuid) => connectToPeer({ identity: keys(id), host: '127.0.0.1', port: ports.get(uuid)!, expectedPeerPublicKey: keys(uuid).publicKey, pairSecret }),
      sweep: n.sweeper.sweep,
      audit: write,
      log: () => undefined,
    });
    n.feeder = createBlobFeeder({
      configDir: n.dir,
      self: { name: id },
      store: n.store,
      sweeper: n.sweeper,
      fetch: async (file, holders) => {
        await n.holdFetch;
        return fetcher.fetch(file, holders);
      },
      holders: () => ids.filter((x) => x !== id).map((x) => ({ uuid: x, name: x })),
      allowed: (actor, message) => mayDeliver(daemon, actor, message),
      keepDays: () => 30,
      now: () => c.clock.seconds,
      audit: write,
      log: () => undefined,
      wake: (actor) => n.host.wake(actor),
      lost: (actor, messageId, reason) => n.host.lost(actor, messageId, reason),
    });
    closers.push(async () => {
      n.feeder.stop();
      await n.host.stop();
    });
  }
  return { c, m1: node('m1'), m2: node('m2') };
}

const until = async (what: string, ready: () => boolean | Promise<boolean>): Promise<void> => {
  for (let i = 0; i < 1000; i++) {
    if (await ready()) {
      return;
    }
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`timeout waiting for: ${what}`);
};

/** `distributeSubmit` on m1 with files of the given contents, sources in the config folder of m1. */
async function submit(c: TestCluster, m1: Node, contents: Buffer[]) {
  const files = createBlobSubmit({ configDir: m1.dir, store: m1.store, sweeper: m1.sweeper, settings: () => DEFAULT_LOG_SETTINGS, lost: async () => [] });
  const commands = distributeCommands({ service: () => c.m('m1').node, awaits: () => c.m('m1').awaits, settings: () => c.settings, precheck: () => ({ refused: [], unknown: [] }), files: () => files, support: () => ({ refusal: async () => undefined }) });
  const sources = contents.map((content, i) => {
    const path = join(m1.dir, `source-${i}.bin`);
    writeFileSync(path, content);
    return { path };
  });
  const sub = await commands.distributeSubmit({ protocol, text: 'task create', actor: 'task', attachments: sources });
  if (!sub.ok) {
    throw new Error(`${sub.message} ${sub.fix}`);
  }
  // the daemon copied them: the caller may delete its files
  for (const source of sources) rmSync(source.path);
  const final = async (): Promise<Extract<DistributeWatchAnswer, { ok: true }>> => {
    let revision = 0;
    for (;;) {
      const w = await commands.distributeWatch({ protocol, id: sub.id, revision });
      if (!w.ok) {
        throw new Error(w.message);
      }
      if (w.final) {
        return w;
      }
      revision = w.revision;
    }
  };
  return { id: sub.id, final };
}

describe('a message with attachments, from one machine to another', () => {
  it('two files sent on m1 reach the actor of m2 as local paths with the same bytes', async () => {
    const { c, m1, m2 } = await twoMachines();
    const contents = [randomBytes(700 * 1024), Buffer.from('second file')];
    const sent = await submit(c, m1, contents);
    const w = await sent.final();
    expect(w.machines.map((m) => [m.machine, m.state])).toEqual(expect.arrayContaining([['m1', 'applied'], ['m2', 'applied']]));
    const line = m2.seen()[0]!;
    expect(line.id).toBe(sent.id);
    expect(line.attachments.map((a) => a.name)).toEqual(['source-0.bin', 'source-1.bin']);
    expect(line.attachments.map((a) => a.path)).toEqual(contents.map((content) => m2.store.path(sha(content))));
    expect(line.attachments.map((a) => sha(readFileSync(a.path)))).toEqual(contents.map(sha));
    expect(m2.audit.filter((e) => e['event'] === 'attachment-fetched')).toHaveLength(2);
    expect(m1.seen()[0]?.attachments.map((a) => a.path)).toEqual(contents.map((content) => m1.store.path(sha(content))));
  });

  it('a file no machine holds any more removes the message: failed on m2, which is divergent and lists it', async () => {
    const { c, m1, m2 } = await twoMachines();
    let release = (): void => undefined;
    m2.holdFetch = new Promise((r) => (release = r));
    const content = Buffer.from('gone before m2 asks');
    const sent = await submit(c, m1, [content]);
    await until('m1 applied it', () => m1.seen().length === 1);
    rmSync(m1.store.path(sha(content)));
    release();
    const w = await sent.final();
    expect(w.machines.find((m) => m.machine === 'm2')).toMatchObject({ state: 'failed', code: 'attachment-lost', divergent: true });
    expect(m2.seen()).toEqual([]);
    const status = await c.m('m2').node.status();
    expect(status.divergentSince).toMatchObject({ index: expect.any(Number) });
    expect(status.lost).toEqual([{ index: expect.any(Number), id: sent.id, reason: expect.stringContaining('source-0.bin') }]);
  });
});
