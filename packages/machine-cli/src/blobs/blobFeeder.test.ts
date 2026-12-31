import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ActorMessage, BlobAnswer, Json, PolicyBody, Shell } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createActorHost, mayDeliver, type ActorDaemonDeps } from '../log/actorDaemon.js';
import type { ActorHost } from '../log/actorHost.js';
import { updateActor } from '../log/actorStore.js';
import { DEFAULT_LOG_SETTINGS } from '../log/logSettings.js';
import type { LogNode } from '../log/logService.js';
import { createBlobFeeder, type BlobFeeder } from './blobFeeder.js';
import { BlobStore } from './blobStore.js';
import { createBlobSweeper } from './blobSweeper.js';

// A queued message with files waits for them, then reaches a real child with their local paths (attachments.md section 5).

const SHELL: Shell = process.platform === 'win32' ? 'cmd' : 'sh';
const NOW = 1_800_000_000;
const PEER = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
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

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

let dir: string;
let host: ActorHost;
let feeder: BlobFeeder;
let store: BlobStore;
let settled: Array<[string, Parameters<LogNode['settleDeferred']>[1]]>;
let audit: Array<Record<string, Json>>;
let recorded: string[];
let fetched: string[];
/** What the other machine holds: hash to content. */
let remote: Map<string, string>;
let answer: BlobAnswer;
let gate: Promise<void>;
let clock: number;
let allowedCommands: boolean;
let maxBytes: number;

const policy = (): PolicyBody =>
  ({ v: 7, target: 'self', version: 1, baseVersion: 0, adminKeyId: 'k', issuedAt: 0, notBefore: 0, notAfter: 9e9, defaults: allowedCommands ? [{ shell: SHELL, command: 'task create', actor: 'task' }] : [], peers: {} }) as unknown as PolicyBody;

function build(): void {
  store = new BlobStore(dir, () => clock);
  const log = (): void => undefined;
  const settings = () => ({ ...DEFAULT_LOG_SETTINGS, attachmentStoreMaxBytes: maxBytes });
  const write = (e: Record<string, Json>): void => void audit.push(e);
  const sweeper = createBlobSweeper({ configDir: dir, store, applied: () => 100, peers: () => [PEER], settings, audit: write, log });
  const daemon: ActorDaemonDeps = {
    configDir: dir,
    self: { name: 'laptop' },
    policy,
    policyMode: () => 'admin',
    usage: { count: () => 0, record: (k) => void recorded.push(k) },
    audit: { write },
    now: () => clock,
    settle: async (id, outcome) => void settled.push([id, outcome]),
    log,
    files: { gate: (actor, message) => feeder.gate(actor, message) },
    onRemoved: () => feeder.kick(),
  };
  host = createActorHost(daemon);
  feeder = createBlobFeeder({
    configDir: dir,
    self: { name: 'laptop' },
    store,
    sweeper,
    fetch: async (file, holders) => {
      await gate;
      const content = remote.get(file.sha256);
      if (content === undefined || answer !== 'held') {
        return { ok: false, answers: holders.map((h) => ({ ...h, answer: content === undefined && answer === 'held' ? 'absent' : answer })) };
      }
      fetched.push(file.sha256);
      store.writeChunk(file.sha256, store.partOffset(file.sha256), Buffer.from(content));
      store.finishPart(file.sha256);
      return { ok: true, answers: [] };
    },
    holders: () => [{ uuid: PEER, name: 'desk' }],
    allowed: (actor, message) => mayDeliver(daemon, actor, message),
    keepDays: () => 30,
    now: () => clock,
    audit: write,
    log,
    wake: (actor) => host.wake(actor),
    lost: (actor, id, reason) => host.lost(actor, id, reason),
  });
}

/** A message as the applier queues it; `content` undefined: the other machine does not hold it. */
function send(index: number, contents: string[], held = true): ActorMessage {
  const attachments = contents.map((content, i) => ({ name: `f${i}.txt`, size: Buffer.byteLength(content), sha256: sha(content) }));
  if (held) {
    for (const content of contents) remote.set(sha(content), content);
  }
  const message: ActorMessage = { id: `p${index}`, index, command: 'task create', at: NOW, author: PEER, catchup: false, attachments };
  for (const a of attachments) store.addRef(a.sha256, a.size, { index, at: NOW });
  host.enqueue('task', message);
  feeder.kick();
  return message;
}

const seen = (): Array<{ id: string; attachments: Array<{ path: string; sha256: string }> }> => {
  try {
    return readFileSync(join(dir, 'seen.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as never);
  } catch {
    // the child did not receive anything yet
    return [];
  }
};
const until = async (ready: () => boolean): Promise<void> => {
  for (let i = 0; i < 500 && !ready(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(ready()).toBe(true);
};
const blockedReason = (): string | undefined => (host.status('task')[0]?.block?.code === 'attachments' ? host.status('task')[0]?.block?.reason : undefined);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-feeder-'));
  writeFileSync(join(dir, 'child.cjs'), CHILD);
  updateActor(dir, 'task', [process.execPath.replaceAll('\\', '/'), join(dir, 'child.cjs').replaceAll('\\', '/')]);
  settled = [];
  audit = [];
  recorded = [];
  fetched = [];
  remote = new Map();
  answer = 'held';
  gate = Promise.resolve();
  clock = NOW;
  allowedCommands = true;
  maxBytes = 1000;
  build();
});
afterEach(async () => {
  feeder.stop();
  await host.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe('a message with attachments', () => {
  it('waits without any event while the fetch runs, then reaches the actor with verified local paths', async () => {
    let release = (): void => undefined;
    gate = new Promise((r) => (release = r));
    send(1, ['one', 'two']);
    await new Promise((r) => setTimeout(r, 50));
    expect(settled).toEqual([]);
    expect(seen()).toEqual([]);
    release();
    await until(() => settled.some(([, o]) => o.state === 'done'));
    expect(seen()[0]?.attachments.map((a) => readFileSync(a.path, 'utf8'))).toEqual(['one', 'two']);
    expect(seen()[0]?.attachments[0]).toMatchObject({ name: 'f0.txt', size: 3, sha256: sha('one'), path: store.path(sha('one')) });
    expect(recorded).toHaveLength(1);
  });

  it('blocks when no holder answers, naming files, machines and fix; recovers on a peer contact', async () => {
    answer = 'unreachable';
    send(1, ['one']);
    await until(() => blockedReason() !== undefined);
    expect(blockedReason()).toContain('f0.txt');
    expect(blockedReason()).toContain('desk');
    expect(blockedReason()).toContain('machine distribute skip task p1');
    expect(settled.at(-1)).toMatchObject(['p1', { state: 'blocked', code: 'actor-blocked' }]);
    expect(recorded).toEqual([]);

    answer = 'held';
    feeder.peerContact(PEER);
    await until(() => settled.some(([, o]) => o.state === 'done'));
  });

  it('can be skipped while blocked, and the next message flows', async () => {
    answer = 'unreachable';
    send(1, ['one']);
    await until(() => blockedReason() !== undefined);
    answer = 'held';
    send(2, ['two']);
    host.skip('task', 'p1');
    await until(() => seen().some((l) => l.id === 'p2'));
  });

  it('that no machine holds is removed as lost, and the queue goes on', async () => {
    send(1, ['gone'], false);
    send(2, ['two']);
    await until(() => seen().some((l) => l.id === 'p2'));
    const lost = settled.find(([id, o]) => id === 'p1' && o.state === 'failed')?.[1];
    expect(lost).toMatchObject({ code: 'attachment-lost' });
    expect(lost?.reason).toContain('f0.txt');
    expect(lost?.fix).toContain('machine distribute --actor task --attach <file> -- task create');
    expect(audit).toContainEqual({ event: 'attachment-lost', sha256: sha('gone'), size: 4 });
  });

  it('that is not allowed fetches nothing and counts no call', async () => {
    allowedCommands = false;
    send(1, ['one']);
    await until(() => host.status('task')[0]?.block?.code === 'not-allowed');
    await new Promise((r) => setTimeout(r, 50));
    expect(fetched).toEqual([]);
    expect(recorded).toEqual([]);
  });

  it('delivers two messages whose files together are above the cap, the head first', async () => {
    maxBytes = 5;
    let release = (): void => undefined;
    gate = new Promise((r) => (release = r));
    send(1, ['aaaa']);
    send(2, ['bbbb']);
    release();
    await until(() => seen().length === 2);
    expect(seen().map((l) => l.id)).toEqual(['p1', 'p2']);
  });

  it('blocks on a cap below its files, naming the setting and the file of the settings', async () => {
    maxBytes = 2;
    send(1, ['one']);
    await until(() => blockedReason() !== undefined);
    expect(blockedReason()).toContain('attachmentStoreMaxBytes');
    expect(blockedReason()).toContain(join(dir, 'log-settings.json'));
    expect(fetched).toEqual([]);
  });

  it('fetches again a stored file that was altered', async () => {
    send(1, ['one']);
    await until(() => seen().length === 1);
    send(2, ['one']);
    await until(() => seen().length === 2);
    writeFileSync(store.path(sha('one')), 'One');
    send(3, ['one']);
    await until(() => seen().length === 3);
    expect(readFileSync(store.path(sha('one')), 'utf8')).toBe('one');
    expect(audit.some((a) => a['event'] === 'attachment-rejected')).toBe(true);
  });

  it('is fetched and delivered after a restart', async () => {
    answer = 'unreachable';
    send(1, ['one']);
    await until(() => blockedReason() !== undefined);
    feeder.stop();
    await host.stop();
    answer = 'held';
    build();
    host.start();
    await until(() => seen().length === 1);
  });
});
