import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateSigningKeyPair, markSentSetDelivered, newRequestsList, parseManifest, recordSentSet, signRequestsList } from '@wadeck-app/machine-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeCommands } from './commands.js';
import { startMachineDaemon } from './daemonEntry.js';
import { readMachine } from './identity.js';
import { readAdminPin, unlockAdminKey } from './admin.js';
import { signNoticeRecipientsFor } from './noticeRecipientsStore.js';
import { readRemoteCache } from './remoteCacheStore.js';
import { transactSentSets } from './sentSetsStore.js';
import { cli, provision } from './testing.js';

// The module backend asks ITS daemon to forward a request that the browser signed with the admin key (decision 74). Here the "browser" is
// the admin code of the CLI: it unlocks the same key file and signs the same document.

const SHELL = process.platform === 'win32' ? 'cmd' : 'sh';

let root: string;
let a: string;
let b: string;
let passphrase: string;
let address: string;
const stoppers: Array<() => Promise<void>> = [];

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-reqvia-'));
  a = join(root, 'a');
  b = join(root, 'b');
  passphrase = await provision(root, a, b, [{ shell: SHELL, command: 'echo allowed' }]);
  const daemon = await startMachineDaemon(b, { port: 0, version: 'e2e', peerPort: 0, peerHost: '127.0.0.1' });
  stoppers.push(daemon.stop);
  address = `127.0.0.1:${daemon.peerPort}`;
  await cli(a, ['peer', 'connect', 'laptop', '--address', address]);
  await cli(a, ['run', 'laptop', '--no-wait', '--address', address, '--shell', SHELL, '--', 'echo', 'something']);
});
afterEach(async () => {
  while (stoppers.length > 0) await stoppers.pop()?.();
  rmSync(root, { recursive: true, force: true });
});

async function signed(over: { target?: string; source?: string } = {}) {
  const self = readMachine(a);
  const target = readMachine(b);
  const pair = await unlockAdminKey(a, async () => passphrase);
  return signRequestsList(newRequestsList({ source: over.source ?? self.uuid, target: over.target ?? target.uuid, limit: 100, now: Math.floor(Date.now() / 1000) }), pair.privateKeyPkcs8);
}

describe('remoteRequests (daemon command for the module backend)', () => {
  it('forwards a browser-signed request to the peer and returns its answer', async () => {
    const r = await makeCommands(a, 'e2e').remoteRequests({ peer: 'laptop', request: await signed() });
    expect(r).toMatchObject({ ok: true, answer: { machine: { name: 'laptop' } } });
    if (r.ok) {
      expect(r.answer.pending.map((g) => g.command)).toEqual(['echo something']);
    }
  });

  it('refuses a request that is not addressed to that peer, before any connection', async () => {
    const r = await makeCommands(a, 'e2e').remoteRequests({ peer: 'laptop', request: await signed({ target: readMachine(a).uuid }) });
    expect(r).toMatchObject({ ok: false, reason: 'wrong-target' });
  });

  it('refuses a request that names another source than this machine', async () => {
    const r = await makeCommands(a, 'e2e').remoteRequests({ peer: 'laptop', request: await signed({ source: readMachine(b).uuid }) });
    expect(r).toMatchObject({ ok: false, reason: 'source-mismatch' });
  });

  it('refuses an unknown peer and a payload of the wrong shape, with the cause', async () => {
    const commands = makeCommands(a, 'e2e');
    expect(await commands.remoteRequests({ peer: 'nas', request: await signed() })).toMatchObject({ ok: false, reason: 'unknown-peer' });
    expect(await commands.remoteRequests({ peer: 'laptop' })).toMatchObject({ ok: false, reason: 'bad-payload' });
    expect(await commands.remoteRequests(undefined)).toMatchObject({ ok: false, reason: 'bad-payload' });
  });

  it('relays the refusal of a peer that does not trust the signature', async () => {
    const tampered = await signed();
    tampered.body = { ...tampered.body, limit: 7 };
    const r = await makeCommands(a, 'e2e').remoteRequests({ peer: 'laptop', request: tampered });
    expect(r).toMatchObject({ ok: false, reason: 'bad-signature' });
  });

  // The daemon forwards only what it can verify itself (threat T-39): the admin signature, the lifetime and the dates, before any connection is opened.
  it('refuses a request that the admin did not sign, before any connection (the peer is not even contacted)', async () => {
    await cli(a, ['peer', 'connect', 'laptop', '--address', '127.0.0.1:1']);
    const tampered = await signed();
    tampered.body = { ...tampered.body, limit: 7 };
    const r = await makeCommands(a, 'e2e').remoteRequests({ peer: 'laptop', request: tampered });
    // `bad-signature`, not `unreachable`: the signature was checked first.
    expect(r).toMatchObject({ ok: false, reason: 'bad-signature' });
  });

  it('refuses a request signed by another key than the pinned admin key', async () => {
    await cli(a, ['peer', 'connect', 'laptop', '--address', '127.0.0.1:1']);
    const other = generateSigningKeyPair();
    const forged = signRequestsList(newRequestsList({ source: readMachine(a).uuid, target: readMachine(b).uuid, limit: 10, now: Math.floor(Date.now() / 1000) }), other.privateKeyPkcs8);
    expect(await makeCommands(a, 'e2e').remoteRequests({ peer: 'laptop', request: forged })).toMatchObject({ ok: false, reason: 'bad-signature' });
  });

  it('refuses an expired request and one valid for more than 30 seconds, with the cause', async () => {
    await cli(a, ['peer', 'connect', 'laptop', '--address', '127.0.0.1:1']);
    const pair = await unlockAdminKey(a, async () => passphrase);
    const now = Math.floor(Date.now() / 1000);
    const base = { source: readMachine(a).uuid, target: readMachine(b).uuid, limit: 10 };
    const old = signRequestsList(newRequestsList({ ...base, now: now - 600 }), pair.privateKeyPkcs8);
    const expired = await makeCommands(a, 'e2e').remoteRequests({ peer: 'laptop', request: old });
    expect(expired).toMatchObject({ ok: false, reason: 'expired' });
    const long = newRequestsList({ ...base, now });
    const stretched = signRequestsList({ ...long, expiresAt: long.issuedAt + 3600 }, pair.privateKeyPkcs8);
    expect(await makeCommands(a, 'e2e').remoteRequests({ peer: 'laptop', request: stretched })).toMatchObject({ ok: false, reason: 'lifetime-too-long' });
  });

  it('reports a peer that cannot be reached with the cause', async () => {
    await cli(a, ['peer', 'connect', 'laptop', '--address', '127.0.0.1:1']);
    const r = await makeCommands(a, 'e2e').remoteRequests({ peer: 'laptop', request: await signed() });
    expect(r).toMatchObject({ ok: false, reason: 'unreachable' });
    // The cause AND the way to proceed, in plain words (the page shows this line as it is).
    if (!r.ok) {
      expect(r.message).toMatch(/^cannot reach laptop: cannot connect to "laptop" at its pinned address 127\.0\.0\.1:1 \(.+\); see: machine peer connect laptop --show$/);
    }
  });
});

describe('requests (daemon command for the module backend)', () => {
  it('returns the local view: pending and the last history entries', async () => {
    const answer = makeCommands(b, 'e2e').requests();
    expect(answer).toMatchObject({ initialized: true, ok: true, self: { name: 'laptop' } });
    if (answer.initialized && answer.ok) {
      expect(answer.summary.pending.map((g) => g.command)).toEqual(['echo something']);
      expect(answer.summary.history.length).toBeGreaterThan(0);
    }
  });

  it('carries the notices of other machines (visible, newest first) and, for a damaged file, an empty list plus noticesError', async () => {
    const stored = (n: number) => ({ machine: '0a1b2c3d-4e5f-4a6b-9c7d-8e9f0a1b2c3d', machineName: 'desktop', receivedAt: 1_800_000_000 - n, id: `3f1c2d3e-4a5b-4c6d-8e7f-${String(n).padStart(12, '0')}`, peer: '6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f', peerName: 'agent-box', shell: 'sh', command: `echo ${n}`, commandTruncated: false, state: 'refused', deadline: null, ts: 1_800_000_000 - n });
    writeFileSync(join(b, 'notices.json'), JSON.stringify({ v: 1, notices: [stored(2), stored(1)] }));
    const answer = makeCommands(b, 'e2e').requests();
    if (!answer.initialized || !answer.ok) {
      throw new Error('unexpected answer');
    }
    expect(answer.notices.map((n) => n.command)).toEqual(['echo 1', 'echo 2']);
    writeFileSync(join(b, 'notices.json'), 'garbage');
    const damaged = makeCommands(b, 'e2e').requests();
    if (!damaged.initialized || !damaged.ok) {
      throw new Error('unexpected answer');
    }
    expect(damaged.notices).toEqual([]);
    expect(damaged.noticesError).toContain('notices.json');
  });
});

// `requests-peek` through the module backend (D-requests-peek): the daemon asks the peer WITHOUT the admin key; the peer decides from its signed recipients list.
describe('remoteRequestsPeek (daemon command for the module backend, no admin key)', () => {
  async function listA(): Promise<void> {
    const key = await unlockAdminKey(a, async () => passphrase);
    signNoticeRecipientsFor(b, { adminPrivateKeyPkcs8: key.privateKeyPkcs8, adminPublicKey: readAdminPin(a).adminPublicKey, selfUuid: readMachine(a).uuid, now: Math.floor(Date.now() / 1000), recipients: [readMachine(a).uuid] });
  }

  it('returns the answer of the peer when this machine is in its notice-recipients list, with nothing signed', async () => {
    await listA();
    const r = await makeCommands(a, 'e2e').remoteRequestsPeek({ peer: 'laptop' });
    expect(r).toMatchObject({ ok: true, answer: { machine: { name: 'laptop' } } });
    if (r.ok) {
      expect(r.answer.pending.map((g) => g.command)).toEqual(['echo something']);
    }
  });

  it('relays the refusal of a peer that does not list this machine, with the fix', async () => {
    const r = await makeCommands(a, 'e2e').remoteRequestsPeek({ peer: 'laptop' });
    expect(r).toMatchObject({ ok: false, reason: 'not-a-recipient' });
    if (!r.ok) {
      expect(r.message).toMatch(/machine admin notify-to/);
    }
  });

  it('refuses an unknown peer and a payload of the wrong shape, with the cause, before any connection', async () => {
    const commands = makeCommands(a, 'e2e');
    expect(await commands.remoteRequestsPeek({ peer: 'nas' })).toMatchObject({ ok: false, reason: 'unknown-peer' });
    expect(await commands.remoteRequestsPeek({})).toMatchObject({ ok: false, reason: 'bad-payload' });
    expect(await commands.remoteRequestsPeek(undefined)).toMatchObject({ ok: false, reason: 'bad-payload' });
    expect(await commands.remoteRequestsPeek({ peer: 'laptop', limit: 0 })).toMatchObject({ ok: false, reason: 'bad-payload' });
  });

  it('reports a peer that cannot be reached with the cause', async () => {
    await cli(a, ['peer', 'connect', 'laptop', '--address', '127.0.0.1:1']);
    expect(await makeCommands(a, 'e2e').remoteRequestsPeek({ peer: 'laptop' })).toMatchObject({ ok: false, reason: 'unreachable' });
  });
});

// MACH-250: the last good read of a peer and what this machine asked it for are kept here, so the page can list them when the peer does not answer.
describe('last-read cache and the kept view (MACH-250)', () => {
  const manifest = () => {
    const parsed = parseManifest(JSON.stringify({ v: 1, name: 'sbx ssh', entries: [{ id: 'a', shell: 'sh', text: 'flow status' }] }), 'sh');
    if (!parsed.ok) {
      throw new Error('invalid');
    }
    return parsed.manifest;
  };
  const record = (state: 'pending-delivery' | 'delivered') =>
    transactSentSets(a, (data) => {
      const withOne = recordSentSet(data, { requestId: '5a4e28ba-2fa1-4d3b-a3f4-0123456789ab', target: { uuid: readMachine(b).uuid, name: 'laptop' }, manifest: manifest(), ttl: 86_400, now: Math.floor(Date.now() / 1000) });
      return { data: state === 'delivered' ? markSentSetDelivered(withOne, { requestId: '5a4e28ba-2fa1-4d3b-a3f4-0123456789ab', setId: '9a4e28ba-2fa1-4d3b-a3f4-0123456789ab', now: Math.floor(Date.now() / 1000) }) : withOne, changed: true, result: undefined };
    });

  it('a successful signed read is cached for that peer with its time', async () => {
    const before = Math.floor(Date.now() / 1000);
    const r = await makeCommands(a, 'e2e').remoteRequests({ peer: 'laptop', request: await signed() });
    expect(r.ok).toBe(true);
    const cached = readRemoteCache(a).peers[readMachine(b).uuid];
    expect(cached?.at).toBeGreaterThanOrEqual(before);
    expect(cached?.answer.pending.map((g) => g.command)).toEqual(['echo something']);
  });

  it('a successful peek is cached too', async () => {
    const key = await unlockAdminKey(a, async () => passphrase);
    signNoticeRecipientsFor(b, { adminPrivateKeyPkcs8: key.privateKeyPkcs8, adminPublicKey: readAdminPin(a).adminPublicKey, selfUuid: readMachine(a).uuid, now: Math.floor(Date.now() / 1000), recipients: [readMachine(a).uuid] });
    expect((await makeCommands(a, 'e2e').remoteRequestsPeek({ peer: 'laptop' })).ok).toBe(true);
    expect(readRemoteCache(a).peers[readMachine(b).uuid]?.answer.machine.name).toBe('laptop');
  });

  it('a failed read leaves the cache as it was', async () => {
    await makeCommands(a, 'e2e').remoteRequests({ peer: 'laptop', request: await signed() });
    const at = readRemoteCache(a).peers[readMachine(b).uuid]?.at;
    await cli(a, ['peer', 'connect', 'laptop', '--address', '127.0.0.1:1']);
    expect(await makeCommands(a, 'e2e').remoteRequests({ peer: 'laptop', request: await signed() })).toMatchObject({ ok: false, reason: 'unreachable' });
    expect(readRemoteCache(a).peers[readMachine(b).uuid]?.at).toBe(at);
  });

  it('a cache that cannot be written does not hide the answer: the read succeeds and the warning names the file and the fix', async () => {
    writeFileSync(join(a, 'remote-requests-cache.json'), '{not json');
    const r = await makeCommands(a, 'e2e').remoteRequests({ peer: 'laptop', request: await signed() });
    expect(r).toMatchObject({ ok: true });
    if (r.ok) {
      expect(r.warnings?.join(' ')).toMatch(/remote-requests-cache\.json[\s\S]*Delete/);
    }
  });

  it('remoteRequestsKept: the cached read and the requests sent to the peer, each with its state and time', async () => {
    await makeCommands(a, 'e2e').remoteRequests({ peer: 'laptop', request: await signed() });
    record('pending-delivery');
    const kept = makeCommands(a, 'e2e').remoteRequestsKept({ peer: 'laptop' });
    expect(kept).toMatchObject({ ok: true, peer: { name: 'laptop' }, cache: { answer: { machine: { name: 'laptop' } } }, sent: [{ state: 'pending-delivery', view: { name: 'sbx ssh' } }] });
  });

  it('remoteRequestsKept: nothing kept is an empty answer, an unknown peer or a wrong payload says so', () => {
    const commands = makeCommands(a, 'e2e');
    expect(commands.remoteRequestsKept({ peer: 'laptop' })).toMatchObject({ ok: true, sent: [] });
    expect(commands.remoteRequestsKept({ peer: 'nas' })).toMatchObject({ ok: false, reason: 'unknown-peer' });
    expect(commands.remoteRequestsKept({})).toMatchObject({ ok: false, reason: 'bad-payload' });
  });

  it('remoteRequestsKept: a record that expired is not listed', () => {
    transactSentSets(a, (data) => ({ data: recordSentSet(data, { requestId: '5a4e28ba-2fa1-4d3b-a3f4-0123456789ab', target: { uuid: readMachine(b).uuid, name: 'laptop' }, manifest: manifest(), ttl: 600, now: Math.floor(Date.now() / 1000) - 5000 }), changed: true, result: undefined }));
    expect(makeCommands(a, 'e2e').remoteRequestsKept({ peer: 'laptop' })).toMatchObject({ ok: true, sent: [] });
  });
});
