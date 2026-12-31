import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Json } from '@wadeck-app/machine-core';
import { afterEach, describe, expect, it } from 'vitest';
import { createBlobSweeper, type BlobSweeper } from '../blobs/blobSweeper.js';
import { BlobStore } from '../blobs/blobStore.js';
import { DEFAULT_LOG_SETTINGS } from './logSettings.js';
import { makeTestCluster, waitFor, type TestCluster } from './logTestCluster.js';

const NOW = 1_800_000_000;
const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

/** A cluster whose machines each hold the same file of slot 1 and purge it with the real sweeper. `silent`: machines that send no `done`, as an older build. */
async function filesCluster(n: number, silent: string[] = []) {
  const stores = new Map<string, BlobStore>();
  const sweepers = new Map<string, BlobSweeper>();
  const registered = new Set<string>();
  let cluster: TestCluster | undefined;
  let sha256 = '';
  for (let i = 1; i <= n; i++) {
    const id = `m${i}`;
    registered.add(id);
    const dir = mkdtempSync(join(tmpdir(), 'files-done-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, 'source'), 'content');
    const store = new BlobStore(dir, () => NOW);
    const file = store.ingest(join(dir, 'source'));
    store.addRef(file.sha256, file.size, { index: 1, at: NOW });
    sha256 = file.sha256;
    stores.set(id, store);
    sweepers.set(id, createBlobSweeper({ configDir: dir, store, applied: () => cluster!.m(id).node.appliedUpTo(), peers: () => [...registered].filter((x) => x !== id), settings: () => DEFAULT_LOG_SETTINGS, audit: (_e: Record<string, Json>) => undefined, log: (l) => { throw new Error(l); } }));
  }
  cluster = makeTestCluster(n, { settings: { catchUpMinIntervalMs: 0 }, files: (id) => (silent.includes(id) ? undefined : sweepers.get(id)) });
  const c = cluster;
  cleanups.push(() => c.ids.forEach((id) => c.m(id).node.stop()));
  const has = (id: string): boolean => stores.get(id)!.has(sha256);
  const contact = (): void => {
    for (const a of c.ids) for (const b of c.ids) if (a !== b && !c.asleep.has(a) && !c.asleep.has(b)) c.m(a).node.onPeerContact(b);
  };
  const submit = async (): Promise<void> => {
    await c.m('m1').node.submit({ topic: 'demo', args: {} });
    await waitFor(() => c.ids.every((id) => c.asleep.has(id) || c.m(id).node.appliedUpTo() === 1), 'slot 1 applied');
  };
  return { c, has, contact, submit, registered };
}

describe('`done` between machines (attachments.md section 6)', () => {
  it('purges the file everywhere once every machine ended the message', async () => {
    const t = await filesCluster(3);
    await t.submit();
    await waitFor(() => {
      t.contact();
      return t.c.ids.every((id) => !t.has(id));
    }, 'every store purged');
  });

  it('keeps it while a machine sleeps, and purges once it wakes', async () => {
    const t = await filesCluster(3);
    t.c.sleep('m3');
    await t.submit();
    await waitFor(() => {
      t.contact();
      return t.c.sent.filter((s) => s.topic === 'log-entries').length >= 2;
    }, 'm1 and m2 exchanged');
    expect([t.has('m1'), t.has('m2')]).toEqual([true, true]);
    await t.c.wake('m3');
    await waitFor(() => {
      t.contact();
      return t.c.ids.every((id) => !t.has(id));
    }, 'every store purged');
  });

  it('stops counting a revoked machine', async () => {
    const t = await filesCluster(3);
    t.c.sleep('m3');
    await t.submit();
    t.registered.delete('m3');
    await waitFor(() => {
      t.contact();
      return !t.has('m1') && !t.has('m2');
    }, 'm1 and m2 purged');
  });

  it('keeps the file for a machine that sends no done, and that machine still accepts the others', async () => {
    const t = await filesCluster(3, ['m3']);
    await t.submit();
    await waitFor(() => {
      t.contact();
      return t.c.sent.filter((s) => s.topic === 'log-entries').length >= 12;
    }, 'several exchanges');
    expect([t.has('m1'), t.has('m2')]).toEqual([true, true]);
  });
});
