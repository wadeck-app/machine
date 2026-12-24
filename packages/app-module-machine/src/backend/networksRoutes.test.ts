import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { harness, HEADER, OTHER_UUID, PEER_UUID, type Harness } from './pageRoutes.testUtil.js';
import { readNetworks, switchNetwork } from './networks.js';

// The Networks page (MACH-197): the named networks of this machine (files of the configuration folder) and the switch of the active one.

const pins = (uuid: string, ...hosts: string[]): string => JSON.stringify({ v: 1, peers: { [uuid]: { type: 'direct', addresses: hosts.map((h) => ({ host: h, port: 7000 })) } } });

let h: Harness;
let dir: string;
beforeEach(() => {
  h = harness('app-module-machine-networks-');
  dir = process.env['MACHINE_CONFIG_DIR'] as string;
  mkdirSync(dir, { recursive: true });
});
afterEach(async () => {
  await h.close();
});

const REACH = { initialized: true, intervalSeconds: 30, machines: [{ uuid: PEER_UUID, name: 'laptop', state: 'direct', text: 'direct (12 ms)', checkedAt: 100 }, { uuid: OTHER_UUID, name: 'nas', state: 'not-direct', text: 'not direct', checkedAt: 100 }] };

describe('readNetworks', () => {
  it('lists only "default" and no pin when the folder holds nothing', () => {
    const read = readNetworks(dir);
    expect(read.active).toBe('default');
    expect(read.networks).toEqual([{ name: 'default', file: 'connections.json', active: true, exists: false, peers: [] }]);
  });

  it('reads the active network, every network with its pinned peers and addresses, and an IPv6 host in brackets', () => {
    writeFileSync(join(dir, 'connections.json'), pins(PEER_UUID, '10.0.0.5'));
    writeFileSync(join(dir, 'connections-home.json'), pins(PEER_UUID, '192.168.1.5', 'fe80::1'));
    writeFileSync(join(dir, 'active-network.json'), JSON.stringify({ v: 1, network: 'home' }));
    const read = readNetworks(dir);
    expect(read.active).toBe('home');
    expect(read.networks.map((n) => [n.name, n.active])).toEqual([['default', false], ['home', true]]);
    expect(read.networks[1]?.peers).toEqual([{ uuid: PEER_UUID, addresses: ['192.168.1.5:7000', '[fe80::1]:7000'] }]);
  });

  it('lists a peer that has settings but no pinned address as no pin (the network "pins nothing")', () => {
    writeFileSync(join(dir, 'connections-empty.json'), JSON.stringify({ v: 1, peers: { [PEER_UUID]: { type: 'direct', shell: 'sh' } } }));
    expect(readNetworks(dir).networks.find((n) => n.name === 'empty')?.peers).toEqual([]);
  });

  it('keeps a damaged network file listed, with its cause and fix as the problem of that network only', () => {
    writeFileSync(join(dir, 'connections-bad.json'), '{ nope');
    const bad = readNetworks(dir).networks.find((n) => n.name === 'bad');
    expect(bad?.problem).toMatch(/connections-bad\.json cannot be used \(not valid JSON\).*Edit it .* or delete it/);
  });

  it('names the fix when active-network.json is damaged', () => {
    writeFileSync(join(dir, 'active-network.json'), 'not json');
    expect(() => readNetworks(dir)).toThrow(/active-network\.json cannot be used \(not valid JSON\).*machine network use <name>/);
  });

  it('lists an active network that has no file, with the fix', () => {
    writeFileSync(join(dir, 'active-network.json'), JSON.stringify({ v: 1, network: 'ghost' }));
    const ghost = readNetworks(dir).networks.find((n) => n.name === 'ghost');
    expect(ghost?.active).toBe(true);
    expect(ghost?.problem).toMatch(/has no file connections-ghost\.json.*--network ghost --address/);
  });
});

describe('switchNetwork', () => {
  beforeEach(() => {
    writeFileSync(join(dir, 'connections.json'), pins(PEER_UUID, '10.0.0.5'));
    writeFileSync(join(dir, 'connections-home.json'), pins(PEER_UUID, '192.168.1.5'));
  });

  it('writes active-network.json in the format of the CLI', () => {
    expect(switchNetwork(dir, 'home', 'default')).toEqual({ active: 'home', was: 'default', changed: true });
    expect(JSON.parse(readFileSync(join(dir, 'active-network.json'), 'utf8'))).toEqual({ v: 1, network: 'home' });
  });

  it('does nothing when the network is already active', () => {
    expect(switchNetwork(dir, 'default', 'default').changed).toBe(false);
    expect(() => readFileSync(join(dir, 'active-network.json'))).toThrow();
  });

  it('refuses an unknown network and says how to create it', () => {
    expect(() => switchNetwork(dir, 'work', 'default')).toThrow(/unknown network "work" \(known: default, home\).*machine peer connect <machine> --network work/);
  });

  it('refuses a network whose file cannot be read, with its cause and fix, and writes nothing', () => {
    writeFileSync(join(dir, 'connections-bad.json'), '{ nope');
    expect(() => switchNetwork(dir, 'bad', 'default')).toThrow(/cannot switch to "bad": .*connections-bad\.json cannot be used \(not valid JSON\)/);
    expect(() => readFileSync(join(dir, 'active-network.json'))).toThrow();
  });

  it('refuses an invalid name before touching any file', () => {
    expect(() => switchNetwork(dir, '../x', 'default')).toThrow(/invalid network name/);
  });

  it('refuses when the active network is no longer the one the page showed, and writes nothing', () => {
    writeFileSync(join(dir, 'active-network.json'), JSON.stringify({ v: 1, network: 'home' }));
    expect(() => switchNetwork(dir, 'default', 'default')).toThrow(/the active network is now "home", not "default".*reload the page/);
    expect(JSON.parse(readFileSync(join(dir, 'active-network.json'), 'utf8')).network).toBe('home');
  });
});

describe('GET /networks', () => {
  it('answers the networks, the names and reachability of the daemon, and the two CLI commands', async () => {
    writeFileSync(join(dir, 'connections-home.json'), pins(PEER_UUID, '192.168.1.5'));
    await h.startDaemon({ reachability: REACH });
    const { status, body } = await h.call('GET /networks', {});
    expect(status).toBe(200);
    expect(body.active).toBe('default');
    expect(body.networks.find((n: { name: string }) => n.name === 'home').peers).toEqual([{ uuid: PEER_UUID, name: 'laptop', addresses: ['192.168.1.5:7000'] }]);
    expect(body.reachability).toEqual({ known: true, peers: [{ uuid: PEER_UUID, name: 'laptop', state: 'direct', text: 'direct (12 ms)', checkedAt: 100 }, { uuid: OTHER_UUID, name: 'nas', state: 'not-direct', text: 'not direct', checkedAt: 100 }] });
    expect(body.commands).toEqual({ copy: 'machine network copy <from> <to>', pin: 'machine peer connect <machine> --network <name> --address <host:port>' });
  });

  it('still lists the networks when the daemon is down, with the reason and uuid as the name', async () => {
    writeFileSync(join(dir, 'connections-home.json'), pins(PEER_UUID, '192.168.1.5'));
    const { status, body } = await h.call('GET /networks', {});
    expect(status).toBe(200);
    expect(body.reachability.known).toBe(false);
    expect(body.reachability.note).toMatch(/Reachability is not shown: the machine daemon is not running/);
    expect(body.networks.find((n: { name: string }) => n.name === 'home').peers[0].name).toBe(PEER_UUID);
  });

  it('answers a 500 that names the file and the fix when active-network.json is damaged', async () => {
    writeFileSync(join(dir, 'active-network.json'), '[]');
    const { status, body } = await h.call('GET /networks', {});
    expect(status).toBe(500);
    expect(body.kind).toBe('active_network_unusable');
    expect(body.message).toMatch(/machine network use <name>/);
  });
});

describe('POST /networks/switch', () => {
  beforeEach(() => {
    writeFileSync(join(dir, 'connections-home.json'), pins(PEER_UUID, '192.168.1.5'));
  });

  it('is a write route', () => {
    expect(h.routes().get('POST /networks/switch')?.options).toEqual({ effect: 'write' });
  });

  it('refuses a request without the module header', async () => {
    const { status } = await h.call('POST /networks/switch', { body: { network: 'home', from: 'default' } });
    expect(status).toBe(403);
  });

  it('switches and answers the new active network', async () => {
    const { status, body } = await h.call('POST /networks/switch', { headers: HEADER, body: { network: 'home', from: 'default' } });
    expect(status).toBe(200);
    expect(body).toMatchObject({ ok: true, active: 'home', was: 'default', changed: true });
    expect(typeof body.switchedAt).toBe('number');
    expect(JSON.parse(readFileSync(join(dir, 'active-network.json'), 'utf8')).network).toBe('home');
  });

  it('answers 400 for a body without the two names, 404 for an unknown network, 409 for a stale page', async () => {
    expect((await h.call('POST /networks/switch', { headers: HEADER, body: { network: 'home' } })).status).toBe(400);
    expect((await h.call('POST /networks/switch', { headers: HEADER, body: { network: 'nope', from: 'default' } })).status).toBe(404);
    const stale = await h.call('POST /networks/switch', { headers: HEADER, body: { network: 'default', from: 'home' } });
    expect(stale.status).toBe(409);
    expect(stale.body.kind).toBe('active_changed');
  });
});
