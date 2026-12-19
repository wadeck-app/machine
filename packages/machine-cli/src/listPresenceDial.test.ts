import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startMachineDaemon, type RunningDaemon } from './daemonEntry.js';
import { derivePresence, relayLines, type PeerRelayInfo } from './listPresence.js';
import { cliRaw, ok, provision } from './testing.js';

// Presence with no relay (relay-free.md section 10, role 6): derived by the short authenticated dial the reachability probe already makes (4 s limit, 4 at a time), with the age of the observation.

describe('derivePresence (pure)', () => {
  const now = 1_000;
  it('a handshake that worked is online, with the age of the check', () => {
    expect(derivePresence(undefined, { state: 'direct', ms: 12, checkedAt: now - 8 }, now)).toEqual({ online: true, by: 'dial', checkedAt: now - 8, ms: 12 });
  });
  it('a failed handshake is offline with its cause and the last time it was seen', () => {
    expect(derivePresence(undefined, { state: 'not-direct', checkedAt: now - 2, lastSeenAt: now - 7200, cause: 'connect ECONNREFUSED' }, now)).toEqual({ online: false, by: 'dial', checkedAt: now - 2, lastSeenAt: now - 7200, cause: 'connect ECONNREFUSED' });
  });
  it('not probed yet: no presence is invented', () => {
    expect(derivePresence(undefined, { state: 'unknown' }, now)).toBeUndefined();
    expect(derivePresence(undefined, undefined, now)).toBeUndefined();
  });
  it('the relay presence stays preferred when the relay said online or offline', () => {
    const relay: PeerRelayInfo = { source: 'relay', addresses: [], online: true };
    expect(derivePresence(relay, { state: 'not-direct', checkedAt: now }, now)).toBeUndefined();
  });
  it('a relay that said nothing about presence does not hide the dial', () => {
    const relay: PeerRelayInfo = { source: 'relay', addresses: [] };
    expect(derivePresence(relay, { state: 'direct', ms: 3, checkedAt: now }, now)).toMatchObject({ online: true });
  });
});

describe('the words', () => {
  const now = 1_000;
  const remembered: PeerRelayInfo = { source: 'last-known', addresses: [{ host: '192.168.1.20', port: 47921 }], seq: 1, noRelay: true };
  it('online by dial: how it was known and how old', () => {
    const text = relayLines(remembered, now, { online: true, by: 'dial', checkedAt: now - 8, ms: 12 }).join('\n');
    expect(text).toMatch(/presence: online \(dialled, handshake 12 ms, checked 8 s ago\)/);
    expect(text).not.toMatch(/presence unknown/);
    expect(text).toMatch(/192\.168\.1\.20:47921/);
  });
  it('offline by dial: the cause, and the last time seen', () => {
    const text = relayLines(remembered, now, { online: false, by: 'dial', checkedAt: now - 2, lastSeenAt: now - 7200, cause: 'connect ECONNREFUSED' }).join('\n');
    expect(text).toMatch(/presence: offline \(dialled, checked 2 s ago, last seen 2 h ago: connect ECONNREFUSED\)/);
  });
  it('no relay and no dial result: still says presence unknown', () => {
    expect(relayLines(remembered, now).join('\n')).toMatch(/presence unknown/);
  });
});

describe('machine list with no relay (real daemon on loopback)', () => {
  let root: string;
  let a: string;
  let b: string;
  let daemon: RunningDaemon | undefined;
  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'machine-presence-'));
    a = join(root, 'a');
    b = join(root, 'b');
    mkdirSync(a);
    mkdirSync(b);
    await provision(root, a, b, []);
  });
  afterEach(async () => {
    await daemon?.stop();
    daemon = undefined;
    rmSync(root, { recursive: true, force: true });
  });

  it('a peer that answers is online, one that does not is offline, in the text and in the JSON', async () => {
    daemon = await startMachineDaemon(b, { port: 0, peerPort: 0, peerHost: '127.0.0.1', version: 'presence-test' });
    await ok(a, ['peer', 'connect', 'laptop', '--address', `127.0.0.1:${daemon.peerPort}`]);
    const on = await cliRaw(a, ['list'], undefined, { allowLoopbackPeers: true });
    expect(on.code, on.err).toBe(0);
    expect(on.out).toMatch(/presence: online \(dialled, handshake \d+ ms, checked \d+ s ago\)/);
    const json = JSON.parse((await cliRaw(a, ['list', '--json'], undefined, { allowLoopbackPeers: true })).out) as { peers: Array<{ name: string; presence?: { online: boolean; by: string } }> };
    expect(json.peers.find((p) => p.name === 'laptop')?.presence).toMatchObject({ online: true, by: 'dial' });

    await daemon.stop();
    daemon = undefined;
    const off = await cliRaw(a, ['list'], undefined, { allowLoopbackPeers: true });
    expect(off.out).toMatch(/presence: offline \(dialled, checked \d+ s ago/);
    const offJson = JSON.parse((await cliRaw(a, ['list', '--json'], undefined, { allowLoopbackPeers: true })).out) as { peers: Array<{ name: string; presence?: { online: boolean; cause?: string } }> };
    const presence = offJson.peers.find((p) => p.name === 'laptop')?.presence;
    expect(presence?.online).toBe(false);
    expect(presence?.cause).toBeTruthy();
  });
});
