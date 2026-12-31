import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_ATTACHMENT_BYTES } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { distributeCommands } from '../log/distributeCommands.js';
import { DISTRIBUTE_PROTOCOL as protocol } from '../log/distributeProtocol.js';
import { DEFAULT_LOG_SETTINGS } from '../log/logSettings.js';
import { writeActorState } from '../log/actorStore.js';
import { BlobStore } from './blobStore.js';
import { createBlobSubmit } from './blobSubmit.js';
import { createBlobSweeper } from './blobSweeper.js';

// What `distributeSubmit` does with `attachments`, and `blobStatus` (attachments.md sections 8 and 9).

const NOW = 1_800_000_000;
const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

let dir: string;
let store: BlobStore;
let submitted: Array<Record<string, unknown>>;
let maxBytes: number;
let unsupported: { message: string; fix: string } | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'blob-submit-'));
  store = new BlobStore(dir, () => NOW);
  submitted = [];
  maxBytes = 1000;
  unsupported = undefined;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const file = (name: string, content: string | Buffer): string => {
  writeFileSync(join(dir, name), content);
  return join(dir, name);
};

function commands() {
  const settings = () => ({ ...DEFAULT_LOG_SETTINGS, attachmentStoreMaxBytes: maxBytes });
  const sweeper = createBlobSweeper({ configDir: dir, store, applied: () => 0, peers: () => [], settings, audit: () => undefined, log: () => undefined });
  const files = createBlobSubmit({ configDir: dir, store, sweeper, settings, lost: async () => [{ index: 2, id: 'p0', reason: 'gone' }] });
  const service = {
    submit: async (cmd: { args: unknown }) => {
      submitted.push(cmd.args as Record<string, unknown>);
      return { id: 'p9' };
    },
    result: () => ({ state: 'pending' as const }),
  };
  const distribute = distributeCommands({ service: () => service, awaits: () => undefined, settings, precheck: () => ({ refused: [], unknown: [] }), files: () => files, support: () => ({ refusal: async () => unsupported }) });
  return { ...distribute, blobStatus: files.status };
}

const submit = (attachments: unknown, over: Record<string, unknown> = {}) => commands().distributeSubmit({ protocol, text: 'task create', actor: 'task', attachments, ...over });

describe('submit with attachments', () => {
  it('copies the files into the store and submits their descriptors: the source may then be removed', async () => {
    const one = file('one.txt', 'one');
    const two = file('two.bin', 'two!');
    expect(await submit([{ path: one }, { path: two, name: 'renamed.bin' }])).toMatchObject({ ok: true, id: 'p9' });
    expect(submitted[0]?.['attachments']).toEqual([{ name: 'one.txt', size: 3, sha256: sha('one') }, { name: 'renamed.bin', size: 4, sha256: sha('two!') }]);
    rmSync(one);
    expect(store.has(sha('one'))).toBe(true);
  });

  const refused = async (attachments: unknown, code: string, text: RegExp, over: Record<string, unknown> = {}): Promise<void> => {
    const answer = await submit(attachments, over);
    expect(answer).toMatchObject({ ok: false, code });
    expect(answer.ok === false && `${answer.message} ${answer.fix}`).toMatch(text);
    expect(submitted).toEqual([]);
    expect(store.entries()).toEqual([]);
  };

  it('refuses attachments without an actor', async () => {
    await refused([{ path: file('a', 'a') }], 'attachments-need-actor', /--actor/, { actor: undefined });
  });

  it('refuses when a target is not proven to support attachments, copying nothing', async () => {
    unsupported = { message: 'mac-m2 is not known to support attachments. Nothing was submitted.', fix: 'machine cli update' };
    await refused([{ path: file('a', 'a') }], 'attachments-unsupported', /mac-m2.*machine cli update/);
  });

  it('does not ask about support for a message without files', async () => {
    unsupported = { message: 'x', fix: 'y' };
    expect(await commands().distributeSubmit({ protocol, text: 'task create', actor: 'task' })).toMatchObject({ ok: true });
  });

  it.each([
    ['a missing file', () => [{ path: join(dir, 'nope') }], /nope.*does not exist/],
    ['a folder', () => (mkdirSync(join(dir, 'sub')), [{ path: join(dir, 'sub') }]), /sub.*not a regular file/],
    ['a relative path', () => [{ path: 'a.txt' }], /a\.txt.*absolute/],
    ['a bad name', () => [{ path: file('a', 'a'), name: '../a' }], /invalid attachment name/],
    ['the same name twice', () => [{ path: file('a', 'a') }, { path: file('b', 'b'), name: 'A' }], /more than once/],
    ['11 files', () => Array.from({ length: 11 }, (_, i) => ({ path: file(`f${i}`, 'x') })), /at most 10/],
    ['an empty list', () => [], /"attachments"/],
  ])('refuses %s', async (_what, attachments, text) => {
    await refused(attachments(), 'attachment-invalid', text);
  });

  it('refuses a file over 10 MiB', async () => {
    maxBytes = 100 * 1024 * 1024;
    await refused([{ path: file('big', Buffer.alloc(MAX_ATTACHMENT_BYTES + 1)) }], 'attachment-invalid', /big.*10485760/);
  });

  it('refuses files that alone are above the cap, naming the sizes, the setting and its file', async () => {
    maxBytes = 3;
    await refused([{ path: file('a', 'aaaa') }], 'attachments-too-large', /4 bytes.*3.*attachmentStoreMaxBytes.*log-settings\.json/);
  });

  it('refuses when the queued files leave no room, naming the queue that holds it', async () => {
    maxBytes = 10;
    store.ingest(file('held', '12345678'));
    writeActorState(dir, { v: 1, actor: 'other', lastIndex: 1, items: [{ id: 'o1', index: 1, command: 'x', at: NOW, author: 'u', catchup: false, attachments: [{ name: 'h', size: 8, sha256: sha('12345678') }] }], head: { phase: 'queued', attempts: 0, interrupted: 0, redelivery: false } });
    const answer = await submit([{ path: file('a', 'aaaa') }]);
    expect(answer).toMatchObject({ ok: false, code: 'attachment-store-full' });
    expect(answer.ok === false && `${answer.message} ${answer.fix}`).toMatch(/"other".*o1.*machine distribute skip other o1/);
    expect(submitted).toEqual([]);
  });
});

describe('blobStatus', () => {
  it('tells the usage, the messages that wait for a file and the lost ones', async () => {
    store.ingest(file('here', 'here'));
    store.addRef(sha('away'), 4, { index: 1, at: NOW });
    writeActorState(dir, { v: 1, actor: 'task', lastIndex: 1, items: [{ id: 'p1', index: 1, command: 'x', at: NOW, author: 'u', catchup: false, attachments: [{ name: 'away.txt', size: 4, sha256: sha('away') }] }], head: { phase: 'queued', attempts: 0, interrupted: 0, redelivery: false } });
    expect(await commands().blobStatus({ protocol })).toEqual({ ok: true, files: 1, bytes: 4, maxBytes: 1000, keepDays: 30, waiting: [{ id: 'p1', actor: 'task', missing: ['away.txt'] }], lost: [{ id: 'p0', cause: 'gone' }] });
  });

  it('refuses a request without a protocol', async () => {
    expect(await commands().blobStatus({})).toMatchObject({ ok: false, code: 'protocol-missing' });
  });
});
