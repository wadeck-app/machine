import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildAddressRecord, type AddressEntry } from '@wadeck-app/machine-core';
import { readMachine } from './identity.js';
import { loadNetwork } from './network.js';
import { PeerAddressError, commitRecords } from './peerAddresses.js';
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
  if (!found) throw new Error('laptop is not a trusted peer of desktop');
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
