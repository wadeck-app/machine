import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { HoldTable, generateSigningKeyPair, type Json } from '@wadeck-app/machine-core';
import { connectToPeer, type PeerSession } from '@wadeck-app/machine-transport';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ApplyResult } from './documentApply.js';
import { startFakeRelay, type FakeRelay } from './fakeRelay.js';
import { HandledIds, MAX_HANDLED_IDS } from './handledIds.js';
import { HandledIds as HandledIdsFromInbox, startInboxLoop, type InboxLoop, type InboxTimer } from './inboxLoop.js';
import { readMachine } from './identity.js';
import { startPeerListener } from './peerService.js';
import { installPolicy } from './network.js';
import { NOW, entry, makeStoreFixture, rm, type StoreFixture } from './policyStoreFixture.js';
import { createRelayClient } from './relayClient.js';
import { writeRelayConfig } from './relayStore.js';
import { FileAuditLog } from './stores.js';

// carriers.md WP-7 (D-C15): ONE handled-id set shared by the relay inbox and the direct / carried delivery, so a relay copy of a document that a peer already
// delivered is deleted as superseded without running an installer.

const A = '1b4e28ba-2fa1-4d3b-a3f4-0123456789ab';
const ID = 'abcdefghijklmnopqrstuv';
const DOC = { body: { v: 2, kind: 'policy', to: '', id: ID, issuedAt: 1, expiresAt: 2, payload: { sealed: 'zzz' } }, signature: 'sig' };
const idleTimer: InboxTimer = { set: () => 0, clear: () => undefined };

let fx: StoreFixture;
let dir: string;
const closers: Array<() => void> = [];
beforeEach(() => {
  fx = makeStoreFixture('machine-handled-');
  dir = mkdtempSync(join(tmpdir(), 'machine-handled-state-'));
});
afterEach(() => {
  while (closers.length > 0) closers.pop()?.();
  rmSync(fx.dir, { recursive: true, force: true });
  rmSync(dir, { recursive: true, force: true });
});

describe('HandledIds module', () => {
  it('is the same class the inbox loop exports (one definition)', () => {
    expect(HandledIdsFromInbox).toBe(HandledIds);
    expect(MAX_HANDLED_IDS).toBe(2048);
  });

  it('reads an inbox-state.json written by the previous format unchanged ({ v: 1, ids })', () => {
    const file = join(dir, 'inbox-state.json');
    writeFileSync(file, `${JSON.stringify({ v: 1, ids: ['a', 'b'] })}\n`);
    const set = new HandledIds(file);
    expect([set.has('a'), set.has('b'), set.has('c')]).toEqual([true, true, false]);
    set.add('c');
    set.flush();
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ v: 1, ids: ['a', 'b', 'c'] });
  });
});

async function peer(handled: HandledIds | undefined, apply: (document: unknown) => ApplyResult, auditFails = false) {
  const admin = generateSigningKeyPair();
  void admin;
  const a = generateSigningKeyPair();
  const b = generateSigningKeyPair();
  const secret = randomBytes(32);
  const problems: string[] = [];
  const audit: Array<Record<string, Json>> = [];
  const listener = await startPeerListener(
    {
      self: { uuid: fx.uuid, name: 'b', createdAt: '', identity: b },
      directory: { lookup: (key) => (key === a.publicKey ? { peerId: A, name: 'a', pairSecret: secret } : undefined) },
      policy: () => undefined,
      usage: { count: () => 0, record: () => undefined },
      audit: {
        write: (e) => {
          if (auditFails && e['event'] === 'document-delivered') {
            throw new Error('disk full');
          }
          audit.push(e);
        },
      },
      now: () => NOW,
      run: async () => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false, truncated: false, outputNotUtf8: false, durationMs: 1 }),
      onProblem: (m) => void problems.push(m),
      holds: { table: new HoldTable(), pollMs: 3, onEnded: () => undefined },
      documents: { apply, ...(handled ? { handled } : {}) },
    },
    { host: '127.0.0.1', port: 0 },
  );
  closers.push(() => listener.close());
  const deliver = async (): Promise<any> => {
    const s: PeerSession = await connectToPeer({ identity: a, host: '127.0.0.1', port: listener.port, expectedPeerPublicKey: b.publicKey, pairSecret: secret });
    closers.push(() => s.close());
    s.send({ type: 'deliver-document', document: DOC });
    return await s.next();
  };
  return { deliver, problems };
}

describe('deliver-document records the handled id', () => {
  it.each(['installed', 'already-installed'] as const)('%s: the id is remembered and written to inbox-state.json at once', async (status) => {
    const handled = new HandledIds(join(dir, 'inbox-state.json'));
    const p = await peer(handled, () => ({ status, kind: 'policy', id: ID }));
    expect(await p.deliver()).toMatchObject({ type: 'deliver-ack', outcome: status });
    expect(handled.has(ID)).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, 'inbox-state.json'), 'utf8'))).toEqual({ v: 1, ids: [ID] });
  });

  it.each<ApplyResult>([
    { status: 'deferred', reason: 'not-yet-valid', kind: 'policy', id: ID, message: 'later' },
    { status: 'waiting', reason: 'waiting-predecessor', kind: 'policy', id: ID, message: 'w', version: 2, baseVersion: 1 },
    { status: 'refused', reason: 'install-refused', kind: 'policy', id: ID, message: 'no' },
    { status: 'unverified', reason: 'bad-signature', kind: 'policy', id: ID },
  ])('%j: the id is NOT remembered', async (result) => {
    const handled = new HandledIds(join(dir, 'inbox-state.json'));
    const p = await peer(handled, () => result);
    await p.deliver();
    expect(handled.has(ID)).toBe(false);
    expect(existsSync(join(dir, 'inbox-state.json'))).toBe(false);
  });

  it('an audit log that cannot be written refuses the delivery and does not remember the id', async () => {
    const handled = new HandledIds(join(dir, 'inbox-state.json'));
    const p = await peer(handled, () => ({ status: 'installed', kind: 'policy', id: ID }), true);
    expect(await p.deliver()).toMatchObject({ type: 'refused', reason: 'audit-unavailable' });
    expect(handled.has(ID)).toBe(false);
  });

  it('a file that cannot be written is said (with the file and the cause) but the installed document is still acknowledged', async () => {
    // A directory where the file should be: the atomic write cannot replace it.
    const handled = new HandledIds(join(dir, 'blocked', 'inbox-state.json'));
    writeFileSync(join(dir, 'blocked'), 'a file where a directory is expected');
    const p = await peer(handled, () => ({ status: 'installed', kind: 'policy', id: ID }));
    expect(await p.deliver()).toMatchObject({ type: 'deliver-ack', outcome: 'installed' });
    expect(p.problems.join('\n')).toMatch(/could not be remembered.*inbox-state\.json/s);
  });

  it('without a shared set the delivery still works (older wiring)', async () => {
    const p = await peer(undefined, () => ({ status: 'installed', kind: 'policy', id: ID }));
    expect(await p.deliver()).toMatchObject({ type: 'deliver-ack' });
  });
});

describe('the relay copy of a handled id', () => {
  let relay: FakeRelay;
  let loop: InboxLoop | undefined;
  let logs: string[];
  beforeEach(async () => {
    installPolicy(fx.dir, fx.policy(1, [entry('a'), entry('b'), entry('c')]), { now: NOW });
    relay = await startFakeRelay();
    writeRelayConfig(fx.dir, { relayUrl: relay.url, token: relay.token, label: 'target', claimedAt: new Date().toISOString() }, false);
    relay.setOwner(fx.uuid, relay.token);
    logs = [];
  });
  afterEach(async () => {
    loop?.stop();
    await relay.close();
  });
  const put = (doc: Parameters<ReturnType<typeof createRelayClient>['putInboxDocument']>[1]) => createRelayClient({ baseUrl: relay.url, token: relay.adminToken }).putInboxDocument(fx.uuid, doc);
  const round = async (handled?: HandledIds): Promise<void> => {
    loop?.stop();
    loop = startInboxLoop({
      configDir: fx.dir,
      self: readMachine(fx.dir),
      client: createRelayClient({ baseUrl: relay.url, token: relay.token }),
      audit: new FileAuditLog(join(fx.dir, 'audit.log')),
      now: () => NOW,
      log: (l) => logs.push(l),
      timer: idleTimer,
      ...(handled ? { handled } : {}),
    });
    await loop.ready;
  };
  const gens = () => readdirSync(fx.dir).filter((n) => /^policy-store\.\d{10}\.json$/.test(n));

  it('is superseded and deleted when the id was handled by another path: no installer runs, nothing is admitted, nothing new is audited as accepted', async () => {
    const doc = fx.document('policy-op', fx.op([rm('a')]));
    const handled = new HandledIds(join(fx.dir, 'inbox-state.json'));
    // What `deliver-document` or a carried copy recorded.
    handled.add(doc.body.id);
    handled.flush();
    await put(doc);
    await round(handled);
    expect(relay.inbox(fx.uuid)).toHaveLength(0);
    expect(gens()).toEqual([]);
    const audit = existsSync(join(fx.dir, 'audit.log')) ? readFileSync(join(fx.dir, 'audit.log'), 'utf8') : '';
    expect(audit).not.toMatch(/document-accepted|policy-op-admitted/);
    expect(logs.join('\n')).toMatch(/already installed/);
  });

  it('an id recorded in the SHARED set after the loop started is seen by the next round (one object, not two copies)', async () => {
    const handled = new HandledIds(join(fx.dir, 'inbox-state.json'));
    await round(handled);
    const doc = fx.document('policy-op', fx.op([rm('b')]));
    handled.add(doc.body.id);
    await put(doc);
    await loop?.runOnce();
    expect(relay.inbox(fx.uuid)).toHaveLength(0);
    expect(gens()).toEqual([]);
  });

  it('an id the set does not know is applied as before and then remembered in the shared set', async () => {
    const handled = new HandledIds(join(fx.dir, 'inbox-state.json'));
    const doc = fx.document('policy-op', fx.op([rm('c')]));
    await put(doc);
    await round(handled);
    expect(gens()).toHaveLength(1);
    expect(handled.has(doc.body.id)).toBe(true);
    expect(relay.inbox(fx.uuid)).toHaveLength(0);
  });
});
