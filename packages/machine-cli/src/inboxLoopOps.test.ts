import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SignedDocument, StoreFs } from '@wadeck-app/machine-core';
import { startFakeRelay, type FakeRelay } from './fakeRelay.js';
import { readMachine } from './identity.js';
import { installPolicy } from './network.js';
import { startInboxLoop, type InboxLoop, type InboxTimer } from './inboxLoop.js';
import { nodeStoreCtx, type StoreCtx } from './policyStore.js';
import { NOW, entry, makeStoreFixture, rm, type StoreFixture } from './policyStoreFixture.js';
import { createRelayClient } from './relayClient.js';
import { writeRelayConfig } from './relayStore.js';
import { createNodeStoreFs } from './storeFs.js';
import { FileAuditLog } from './stores.js';

// Package 4 end to end on the inbox: the relay copy of a policy-op is deleted only after the commit is read back, a held op stays with a typed reason, a refused one is
// named and deleted.

let fx: StoreFixture;
let relay: FakeRelay;
let logs: string[];
let loop: InboxLoop | undefined;
const idleTimer: InboxTimer = { set: () => 0, clear: () => undefined };

beforeEach(async () => {
  fx = makeStoreFixture('machine-inbox-ops-');
  installPolicy(fx.dir, fx.policy(1, [entry('a'), entry('b'), entry('c')]), { now: NOW });
  relay = await startFakeRelay();
  writeRelayConfig(fx.dir, { relayUrl: relay.url, token: relay.token, label: 'target', claimedAt: new Date().toISOString() }, false);
  relay.setOwner(fx.uuid, relay.token);
  logs = [];
  loop = undefined;
});
afterEach(async () => {
  loop?.stop();
  await relay.close();
  rmSync(fx.dir, { recursive: true, force: true });
});

const put = (doc: SignedDocument) => createRelayClient({ baseUrl: relay.url, token: relay.adminToken }).putInboxDocument(fx.uuid, doc);
const inbox = () => relay.inbox(fx.uuid);
const audit = (): string => (existsSync(join(fx.dir, 'audit.log')) ? readFileSync(join(fx.dir, 'audit.log'), 'utf8') : '');
const gens = () => readdirSync(fx.dir).filter((n) => /^policy-store\.\d{10}\.json$/.test(n)).sort();

async function round(over: { storeContext?: (dir: string, now: number) => StoreCtx; now?: () => number } = {}): Promise<void> {
  loop?.stop();
  loop = startInboxLoop({
    configDir: fx.dir,
    self: readMachine(fx.dir),
    client: createRelayClient({ baseUrl: relay.url, token: relay.token }),
    audit: new FileAuditLog(join(fx.dir, 'audit.log')),
    now: over.now ?? (() => NOW),
    log: (l) => logs.push(l),
    timer: idleTimer,
    ...(over.storeContext ? { storeContext: over.storeContext } : {}),
  });
  await loop.ready;
}

describe('policy-op documents in the inbox', () => {
  it('admits the op, audits it, and deletes the relay copy', async () => {
    await put(fx.document('policy-op', fx.op([rm('a')])));
    expect(inbox()).toHaveLength(1);
    await round();
    expect(inbox()).toHaveLength(0);
    expect(gens()).toHaveLength(1);
    expect(audit()).toMatch(/policy-op-admitted/);
    expect(audit()).toMatch(/document-accepted/);
  });

  it('a held op stays in the inbox with its TYPED reason, said once with cause and fix; when the file is repaired the next round admits it and deletes it', async () => {
    await put(fx.document('policy-op', fx.op([rm('a')])));
    await round();
    const file = join(fx.dir, gens()[0] as string);
    const good = readFileSync(file, 'utf8');
    writeFileSync(file, '{ damaged');
    await put(fx.document('policy-op', fx.op([rm('b')])));
    await round();
    // A second look by the same daemon: nothing new is said.
    await loop?.runOnce();
    expect(inbox()).toHaveLength(1);
    expect(audit()).toMatch(/"event":"document-deferred".*"reason":"store-damaged"/);
    expect(audit()).not.toMatch(/"reason":"not-yet-valid"/);
    const held = logs.filter((l) => /HELD \(store-damaged\)/.test(l));
    expect(held).toHaveLength(1);
    expect(held[0]).toMatch(/policy-store\.0000000001\.json/);
    writeFileSync(file, good);
    await round();
    expect(inbox()).toHaveLength(0);
  });

  it('a permanently invalid op (expired window) is refused with its reason, audited and deleted', async () => {
    const op = fx.op([rm('a')], { now: NOW - 5 * 86_400 });
    await put(fx.document('policy-op', op, { now: NOW }));
    await round();
    expect(inbox()).toHaveLength(0);
    expect(audit()).toMatch(/"event":"document-rejected".*"reason":"expired"/);
    expect(gens()).toEqual([]);
  });

  it('the relay copy is NOT deleted when the commit cannot be read back; the retry finds the published generation and acknowledges (no second commit)', async () => {
    await put(fx.document('policy-op', fx.op([rm('a')])));
    await round();
    const real = createNodeStoreFs();
    let armed = true;
    const flaky: StoreFs = { ...real, readFile: (p) => (armed && /policy-store\.0000000002\.json$/.test(p) ? `${real.readFile(p)} ` : real.readFile(p)) };
    await put(fx.document('policy-op', fx.op([rm('b')])));
    await round({ storeContext: (dir, now) => ({ ...nodeStoreCtx(dir, now), fs: flaky }) });
    expect(inbox()).toHaveLength(1);
    expect(logs.join('\n')).toMatch(/does not hold the content that was just published/);
    armed = false;
    await round();
    expect(inbox()).toHaveLength(0);
    expect(gens()).toHaveLength(2);
  });
});
