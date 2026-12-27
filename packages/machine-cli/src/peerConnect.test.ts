import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildAddressRecord, type AddressEntry } from '@wadeck-app/machine-core';
import { readMachine } from './identity.js';
import { loadNetwork } from './network.js';
import { PeerAddressError, commitRecords, peerRecordsFile } from './peerAddresses.js';
import { discoveredFile, writeDiscovered, type StoredHint } from './discoveryStore.js';
import { resolvePeerTarget, type PeerToReach } from './peerConnect.js';
import { RelayError, type RelayClient } from './relayClient.js';
import { relayFile } from './relayStore.js';
import { provision } from './testing.js';

// R-A (relay-free.md section 4 and 7): the relay is optional for `run` / `ping`: with no relay configured, or a relay that cannot be reached,
// the addresses remembered from an earlier verified record are used, with ONE [warn] naming the source. Never silently.

let root: string;
let a: string;
let b: string;
let now: number;
const ADDRESSES: AddressEntry[] = [{ host: '192.168.1.20', port: 47921 }];

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'machine-peer-target-'));
  a = join(root, 'a');
  b = join(root, 'b');
  mkdirSync(a);
  mkdirSync(b);
  await provision(root, a, b, []);
  now = Math.floor(Date.now() / 1000);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const peer = (): PeerToReach => {
  const found = loadNetwork(a, now).directory.find(readMachine(b).uuid);
  if (!found) {
    throw new Error('laptop is not a trusted peer of desktop');
  }
  return { peerId: found.peerId, name: found.name, identityPublicKey: found.identityPublicKey, pairSecret: Buffer.alloc(32) };
};
const remember = (seq = 1, addresses: AddressEntry[] = ADDRESSES): void => {
  const r = buildAddressRecord({ uuid: readMachine(b).uuid, addresses, seq, issuedAt: now - 3600 }, readMachine(b).identity.privateKeyPkcs8);
  commitRecords(a, { [readMachine(b).uuid]: { seq, signature: r.signature, addresses, issuedAt: now - 3600, seenAt: now - 600 } });
};
const configureRelay = (): void => {
  mkdirSync(join(a, '_secrets_'), { recursive: true });
  writeFileSync(relayFile(a), JSON.stringify({ relayUrl: 'https://relay.invalid', token: 'x'.repeat(40) }), { mode: 0o600 });
};
const downRelay: RelayClient = {
  getMachine: async () => {
    throw new RelayError({ status: 0, message: 'the relay https://relay.invalid cannot be reached (ENOTFOUND)' });
  },
} as unknown as RelayClient;

const resolve = async (extra: Partial<Parameters<typeof resolvePeerTarget>[2]> = {}) => {
  const warnings: string[] = [];
  const target = await resolvePeerTarget(a, peer(), { now, allowLocal: false, warn: (l) => warnings.push(l), ...extra });
  return { target, warnings };
};

describe('resolvePeerTarget without a relay (R-A)', () => {
  it('no relay configured, a remembered record: uses it with one warning that names the source and how to refresh', async () => {
    remember();
    const { target, warnings } = await resolve();
    expect(target.source).toBe('remembered');
    expect(target.addresses).toEqual(ADDRESSES);
    expect(target.seq).toBe(1);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/no relay is configured/);
    expect(warnings[0]).toMatch(/remembered/);
    expect(warnings[0]).toMatch(/--address/);
  });

  it('a relay that cannot be reached, a remembered record: uses it with one warning that carries the relay error', async () => {
    remember();
    configureRelay();
    const { target, warnings } = await resolve({ client: downRelay });
    expect(target.source).toBe('remembered');
    expect(target.addresses).toEqual(ADDRESSES);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/cannot be reached \(ENOTFOUND\)/);
    expect(warnings[0]).toMatch(/remembered/);
  });

  it('neither a relay nor a remembered record: fails loudly with the cause and every way out', async () => {
    const error = await resolve().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PeerAddressError);
    const message = (error as Error).message;
    expect(message).toMatch(/no address known for "laptop"/);
    expect(message).toMatch(/no relay is configured/);
    expect(message).toMatch(/no address of "laptop" is remembered/);
    expect(message).toMatch(/--address <host:port>/);
    expect(message).toMatch(/machine peer connect/);
  });

  it('a relay that cannot be reached and nothing remembered: the error names the relay failure AND the missing memory', async () => {
    configureRelay();
    const error = await resolve({ client: downRelay }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PeerAddressError);
    const message = (error as Error).message;
    expect(message).toMatch(/cannot be reached \(ENOTFOUND\)/);
    expect(message).toMatch(/no address of "laptop" is remembered/);
    expect(message).toMatch(/--address <host:port>/);
  });

  it('a relay that REFUSES the record (a bad signature) never falls back to the memory: that is not an outage', async () => {
    remember();
    configureRelay();
    const forged = buildAddressRecord({ uuid: readMachine(b).uuid, addresses: [{ host: '10.9.9.9', port: 1 }], seq: 9, issuedAt: now }, readMachine(a).identity.privateKeyPkcs8);
    const client = { getMachine: async () => ({ uuid: readMachine(b).uuid, record: forged }) } as unknown as RelayClient;
    const error = await resolve({ client }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PeerAddressError);
    expect((error as Error).message).toMatch(/refused/);
  });

  it('a remembered address that is a loopback or metadata address is refused, not used', async () => {
    remember(1, [{ host: '127.0.0.1', port: 47921 }]);
    const error = await resolve().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PeerAddressError);
    expect((error as Error).message).toMatch(/127\.0\.0\.1/);
    expect((error as Error).message).toMatch(/--address <host:port>/);
  });

  it('--address and pinned addresses still win and say nothing about a relay', async () => {
    remember();
    const viaAddress = await resolve({ address: '192.168.1.99:47921' });
    expect(viaAddress.target.source).toBe('override');
    expect(viaAddress.warnings).toEqual([]);
    const viaPin = await resolve({ pinned: [{ host: '192.168.1.98', port: 47921 }] });
    expect(viaPin.target.source).toBe('pinned');
    expect(viaPin.warnings).toEqual([]);
  });
});

describe('resolvePeerTarget with LAN hints (use A of lan-discovery.md)', () => {
  const HINT = { host: '192.168.1.77', port: 47921 };
  const hint = (host = HINT.host, ageMs = 14_000): StoredHint => ({ uuid: readMachine(b).uuid, host, port: 47921, seenAt: now * 1000 - ageMs });

  it('order: --address, pinned, discovered, signed relay record, remembered: a hint comes after the pinned addresses and before the relay ones', async () => {
    remember();
    writeDiscovered(a, [hint()]);
    const pinned = await resolve({ pinned: [{ host: '192.168.1.98', port: 47921 }] });
    expect(pinned.target.source).toBe('pinned');
    expect(pinned.target.addresses.map((x) => x.host)).toEqual(['192.168.1.98', HINT.host]);
    const remembered = await resolve();
    expect(remembered.target.addresses.map((x) => x.host)).toEqual([HINT.host, ADDRESSES[0]?.host]);
    const override = await resolve({ address: '192.168.1.99:47921' });
    expect(override.target.addresses).toEqual([{ host: '192.168.1.99', port: 47921 }]);
  });

  it('the use is told once with the age, as information (never a warning)', async () => {
    remember();
    writeDiscovered(a, [hint()]);
    const infos: string[] = [];
    const { warnings } = await resolve({ info: (l) => infos.push(l) });
    expect(infos).toEqual([`laptop: ${HINT.host}:${HINT.port} found on the LAN 14 s ago`]);
    expect(warnings.join('\n')).not.toMatch(/found on the LAN/);
  });

  it('no relay and nothing remembered but a fresh hint: the hint is used (source discovered) instead of failing', async () => {
    writeDiscovered(a, [hint()]);
    const { target } = await resolve();
    expect(target.source).toBe('discovered');
    expect(target.addresses).toEqual([HINT]);
  });

  it('with no hint nothing changes (no info line, same error as before)', async () => {
    const infos: string[] = [];
    await expect(resolve({ info: (l) => infos.push(l) })).rejects.toThrow(/no address known/);
    expect(infos).toEqual([]);
  });

  it('at most 2 hints are tried, the newest first, and an expired or loopback line of the file is ignored', async () => {
    remember();
    writeDiscovered(a, [hint('192.168.1.71', 1000), hint('192.168.1.72', 2000), hint('192.168.1.73', 3000), hint('192.168.1.74', 11 * 60_000)]);
    const { target } = await resolve();
    expect(target.addresses.map((x) => x.host).slice(0, 2)).toEqual(['192.168.1.71', '192.168.1.72']);
    expect(target.addresses.map((x) => x.host)).not.toContain('192.168.1.73');
    expect(target.addresses.map((x) => x.host)).not.toContain('192.168.1.74');
    writeFileSync(discoveredFile(a), JSON.stringify({ v: 1, hints: [{ uuid: readMachine(b).uuid, host: '127.0.0.1', port: 47921, seenAt: now * 1000 }] }));
    const bad = await resolve();
    expect(bad.target.addresses.map((x) => x.host)).not.toContain('127.0.0.1');
    expect(bad.warnings.join('\n')).toMatch(/127\.0\.0\.1.*loopback/);
  });

  it('a hint is never written to peer-records.json and never replaces a signed record (rollback guard of T-33 untouched)', async () => {
    remember(5);
    const before = readFileSync(peerRecordsFile(a), 'utf8');
    writeDiscovered(a, [hint()]);
    await resolve();
    expect(readFileSync(peerRecordsFile(a), 'utf8')).toBe(before);
  });
});
