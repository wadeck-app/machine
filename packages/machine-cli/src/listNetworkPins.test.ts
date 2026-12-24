import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { otherNetworkPins } from './listNetworkPins.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const pins = (uuid: string, host: string): string => JSON.stringify({ v: 1, peers: { [uuid]: { type: 'direct', addresses: [{ host, port: 7000 }] } } });

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'machine-netpins-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('otherNetworkPins', () => {
  it('lists, per peer, the other networks that pin an address; the active network is not "other"', () => {
    writeFileSync(join(dir, 'connections-vissigen.json'), pins(A, '10.0.0.1'));
    writeFileSync(join(dir, 'connections-home.json'), pins(B, '192.168.1.5'));
    writeFileSync(join(dir, 'active-network.json'), JSON.stringify({ v: 1, network: 'vissigen' }));
    const r = otherNetworkPins(dir);
    expect(r?.active).toBe('vissigen');
    expect(r?.byPeer.get(B)).toEqual(['home']);
    expect(r?.byPeer.has(A)).toBe(false);
  });

  it('ignores a peer entry that pins no address, and a network file that cannot be read', () => {
    writeFileSync(join(dir, 'connections-home.json'), JSON.stringify({ v: 1, peers: { [B]: { type: 'direct', shell: 'sh' } } }));
    writeFileSync(join(dir, 'connections-bad.json'), '{ nope');
    expect(otherNetworkPins(dir)?.byPeer.size).toBe(0);
  });

  it('is undefined when active-network.json is damaged (the list itself reports it)', () => {
    writeFileSync(join(dir, 'active-network.json'), 'x');
    expect(otherNetworkPins(dir)).toBeUndefined();
  });
});
