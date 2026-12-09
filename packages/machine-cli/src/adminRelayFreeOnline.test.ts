import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { buildDocument, documentId, nextPolicyBody, signPolicy } from '@wadeck-app/machine-core';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { unlockAdminKey } from './admin.js';
import { startMachineDaemon, type RunningDaemon } from './daemonEntry.js';
import { retryDelivery, retainedDelivery } from './deliveryRetry.js';
import { directDeliveryFor } from './directDelivery.js';
import { readMachine } from './identity.js';
import { allowContext, submitPolicy } from './policyWeb.js';
import { startFakeRelay, type FakeRelay } from './fakeRelay.js';
import type { InboxTimer } from './inboxLoop.js';
import { relayAdminFile } from './relayStore.js';
import { cli, fakeTiming, ok } from './testing.js';

// An admin command with NO admin relay token reaches an ONLINE machine over the peer channel (deliver-document with acknowledgement, decision 86), end to end with a real daemon on loopback.
// The relay below only enrolled the two machines; it receives nothing afterwards.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';
const yes = async () => 'y';
const idleTimer: InboxTimer = { set: () => 0, clear: () => undefined };

let root: string;
let a: string;
let b: string;
let relay: FakeRelay;
let passphrase: string;
let daemon: RunningDaemon | undefined;
let mark = 0;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-relayfree-online-'));
  a = join(root, 'a');
  b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
  relay = await startFakeRelay({ code: '12345678', moreCodes: ['22223333'], adminCode: '87654321' });
  await ok(a, ['init', '--name', 'desktop']);
  const init = await ok(a, ['admin', 'init', '--generate']);
  passphrase = /passphrase[^\n]*\n\s*([A-Z0-9 -]{20,})/i.exec(init.err)?.[1]?.trim() ?? '';
  await ok(a, ['admin', 'login', '87654321', '--full-access', '--relay', relay.url]);
  const first = await cli(a, ['join', '12345678', '--relay', relay.url], async () => passphrase, { timing: fakeTiming(), ask: async () => 'n' });
  expect(first.code, first.err).toBe(0);
  await ok(b, ['init', '--name', 'laptop']);
  await ok(b, ['join', '22223333', '--relay', relay.url, '--no-wait']);
  const approved = await cli(a, ['admin', 'approve', '--relay', relay.url], async () => passphrase, { ask: yes });
  expect(approved.code, approved.err).toBe(0);
  const joined = await cli(b, ['join', '--resume'], undefined, { timing: fakeTiming(), ask: yes });
  expect(joined.code, joined.err).toBe(0);
  rmSync(relayAdminFile(a));
  mark = relay.requests.length;
});
afterEach(async () => {
  await daemon?.stop();
  daemon = undefined;
  await relay.close();
  rmSync(root, { recursive: true, force: true });
});

// What the ADMIN machine sent to the relay (the daemon of the target keeps heartbeating and acknowledging its own inbox, which is not under test).
const relayWrites = () => relay.requests.slice(mark).filter((q) => (q.method === 'PUT' && /\/inbox\//.test(q.path)) || (q.method === 'DELETE' && !/\/inbox\//.test(q.path)));

describe('no admin relay token, the target is online', () => {
  it('allow: delivered directly, installed (status shows the version), exit 0, nothing sent to the relay', async () => {
    daemon = await startMachineDaemon(b, { port: 0, version: 'e2e', peerPort: 0, peerHost: '127.0.0.1', advertise: [], inbox: { timer: idleTimer }, log: () => undefined });
    await ok(a, ['peer', 'connect', 'laptop', '--address', `127.0.0.1:${daemon.peerPort}`]);
    mark = relay.requests.length;
    const r = await cli(a, ['admin', 'allow', 'laptop', '--shell', SHELL, '--', 'echo', 'hi'], async () => passphrase, { ask: yes });
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/Delivered directly to laptop \(installed, \d+\.\d s\)/);
    expect(r.out).toMatch(/is in force on "laptop" now/);
    expect(r.out).not.toMatch(/offline|relay inbox of/);
    expect(relayWrites()).toEqual([]);
    expect((JSON.parse((await ok(b, ['status', '--json'])).out) as { policyVersion?: number }).policyVersion).toBe(1);
  });

  it('allow, the target stopped answering: offline, exit 0, the exact command to run later; then it comes online and `distribute --policy` delivers it', async () => {
    daemon = await startMachineDaemon(b, { port: 0, version: 'e2e', peerPort: 0, peerHost: '127.0.0.1', advertise: [], inbox: { timer: idleTimer }, log: () => undefined });
    // Nothing listens on the pinned address: refused at once.
    await ok(a, ['peer', 'connect', 'laptop', '--address', '127.0.0.1:1']);
    const out = join(root, 'p.json');
    const first = await cli(a, ['admin', 'allow', 'laptop', '--shell', SHELL, '--out', out, '--', 'echo', 'later'], async () => passphrase, { ask: yes });
    expect(first.code, first.err).toBe(0);
    expect(first.out).toMatch(/offline, not told yet: laptop/);
    expect(first.out).toContain(`machine admin distribute --policy ${out}`);
    // The machine is back (the address is pinned again).
    await ok(a, ['peer', 'connect', 'laptop', '--address', `127.0.0.1:${daemon.peerPort}`]);
    const again = await cli(a, ['admin', 'distribute', '--policy', out], async () => passphrase);
    expect(again.code, again.err).toBe(0);
    expect(again.out).toMatch(/Delivered directly to laptop/);
    expect(relayWrites()).toEqual([]);
    expect((JSON.parse((await ok(b, ['status', '--json'])).out) as { policyVersion?: number }).policyVersion).toBe(1);
  });
  it('page Allow while the target is offline retains the policy; Retry delivery still-offline, then online, installs it (real daemon, no relay)', async () => {
    daemon = await startMachineDaemon(b, { port: 0, version: 'e2e', peerPort: 0, peerHost: '127.0.0.1', advertise: [], inbox: { timer: idleTimer }, log: () => undefined });
    const nowS = () => Math.floor(Date.now() / 1000);
    // A new one per call, like the daemon (it reads the pinned address at its first delivery).
    const direct = () => directDeliveryFor(a, { now: nowS });
    const uuid = readMachine(b).uuid;
    // The page: context, then the policy and its sealed inbox document signed with the admin key (same rules as the browser build).
    const context = allowContext(a, { machine: 'laptop' }, nowS());
    if (!context.ok) throw new Error(context.message);
    const pair = await unlockAdminKey(a, async () => passphrase);
    const edit = nextPolicyBody(context.current?.body, { target: uuid, adminKeyId: context.adminKeyId, now: nowS() }, { kind: 'allow', entry: { shell: SHELL as 'cmd', command: 'echo later' } });
    if (!edit.changed) throw new Error(edit.reason);
    const policy = signPolicy(edit.body, pair.privateKeyPkcs8);
    const document = buildDocument(
      { kind: 'policy', to: uuid, id: documentId(`v2:policy:${uuid}:${policy.body.version}:${policy.signature}`), issuedAt: policy.body.issuedAt, expiresAt: Math.min(policy.body.issuedAt + 30 * 86400, policy.body.notAfter), payload: policy as never, recipientIdentityPublicKey: context.target.identityPublicKey },
      pair.privateKeyPkcs8,
    );
    // Nothing listens on the pinned address: offline.
    await ok(a, ['peer', 'connect', 'laptop', '--address', '127.0.0.1:1']);
    mark = relay.requests.length;
    const first = await submitPolicy(a, { policy, document }, nowS(), { direct: direct() });
    expect(first).toMatchObject({ ok: true, delivery: 'offline' });
    expect(retainedDelivery(a, uuid)?.kind).toBe('policy');
    // Retry while still offline: the marker, nothing delivered.
    const still = await retryDelivery(a, { uuid }, nowS(), { direct: direct() });
    expect(still).toMatchObject({ ok: true, stillOffline: [{ uuid, name: 'laptop' }] });
    expect((JSON.parse((await ok(b, ['status', '--json'])).out) as { policyVersion?: number }).policyVersion).toBeUndefined();
    // The machine is back: Retry delivery installs the very same policy.
    await ok(a, ['peer', 'connect', 'laptop', '--address', `127.0.0.1:${daemon.peerPort}`]);
    const done = await retryDelivery(a, { uuid }, nowS(), { direct: direct() });
    expect(done).toMatchObject({ ok: true, failed: false, machines: [{ name: 'laptop', state: 'delivered' }] });
    expect((done as { stillOffline?: unknown }).stillOffline).toBeUndefined();
    expect((JSON.parse((await ok(b, ['status', '--json'])).out) as { policyVersion?: number }).policyVersion).toBe(1);
    expect(retainedDelivery(a, uuid)).toBeUndefined();
    expect(relayWrites()).toEqual([]);
  });
});
