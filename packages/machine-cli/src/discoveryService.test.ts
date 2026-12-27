import { DISCOVERY_GROUP, DISCOVERY_PORT, encodeScan, encodeScanAnswer, decodeDatagram, type CategoryRead, type DiscoveryMode, type DiscoveryPeer, type NetworkInterfacesShape } from '@wadeck-app/machine-core';
import { describe, expect, it } from 'vitest';
import { createDiscoveryService, createOnceLog, scanLan } from './discoveryService.js';
import { FakeLan, type FakeSocket } from './discoveryTesting.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const SECRET = Buffer.alloc(32, 4);
const NOW = 1_700_000_000_000;

const nics = (address: string): NetworkInterfacesShape => ({ Ethernet: [{ address, netmask: '255.255.255.0', family: 'IPv4', internal: false }] });

function machine(lan: FakeLan, o: { uuid: string; peer: string; address: string; name: string; mode?: DiscoveryMode; platform?: NodeJS.Platform; windowOpen?: () => boolean; peers?: DiscoveryPeer[]; categories?: CategoryRead; persist?: (h: never) => void; delays?: number[]; logs?: string[]; scanned?: string[] }) {
  const peers = o.peers ?? [{ uuid: o.peer, pairSecret: SECRET }];
  const logs = o.logs ?? [];
  return createDiscoveryService({
    selfUuid: o.uuid,
    selfName: () => o.name,
    keyIdPrefix: () => 'abcdef0123456789',
    peerPort: () => 47921,
    peers: () => peers,
    mode: () => o.mode ?? 'on',
    windowOpen: o.windowOpen ?? (() => false),
    interfaces: () => nics(o.address),
    categories: async () => o.categories ?? { kind: 'undetectable' },
    platform: o.platform ?? 'linux',
    now: () => NOW,
    socket: lan.factory(o.address),
    log: (line) => logs.push(line),
    ...(o.scanned !== undefined ? { onScanAnswered: (address: string) => void o.scanned?.push(address) } : {}),
    ...(o.persist !== undefined ? { persist: o.persist as never } : {}),
    delay: async (ms) => void o.delays?.push(ms),
    jitterMs: () => 123,
    random: (n) => Buffer.alloc(n, 5),
  });
}

describe('activation', () => {
  it('nothing active (auto on Linux, no window): no socket is ever created', async () => {
    const lan = new FakeLan();
    const svc = machine(lan, { uuid: A, peer: B, address: '192.168.1.10', name: 'a', mode: 'auto' });
    await svc.refresh();
    expect(lan.sockets).toHaveLength(0);
    expect(svc.status().line).toMatch(/^discovery: auto, nothing active/);
  });
  it('mode off with an open window: still no socket', async () => {
    const lan = new FakeLan();
    const svc = machine(lan, { uuid: A, peer: B, address: '192.168.1.10', name: 'a', mode: 'off', windowOpen: () => true });
    await svc.refresh();
    expect(lan.sockets).toHaveLength(0);
    expect(svc.status().line).toMatch(/^discovery: off/);
  });
  it('an introduction window opens the socket and its end closes it', async () => {
    const lan = new FakeLan();
    let open = false;
    const svc = machine(lan, { uuid: A, peer: B, address: '192.168.1.10', name: 'a', mode: 'auto', windowOpen: () => open });
    await svc.refresh();
    expect(lan.sockets).toHaveLength(0);
    open = true;
    await svc.refresh();
    expect(lan.sockets.filter((s) => s.bound)).toHaveLength(1);
    expect(lan.sockets[0]?.memberships).toEqual([DISCOVERY_GROUP]);
    expect(svc.status().line).toMatch(/introduction window/);
    open = false;
    await svc.refresh();
    expect(lan.sockets.every((s) => s.closed)).toBe(true);
  });
  it('a bind error is reported as ACTIVE BUT NOT LISTENING with the cause, never silent, and the socket is closed', async () => {
    const lan = new FakeLan();
    const logs: string[] = [];
    const factory = lan.factory('192.168.1.10');
    const svc = createDiscoveryService({ ...baseDeps(lan, logs), socket: () => Object.assign(factory() as FakeSocket, { failBind: 'EADDRINUSE: port 47921 in use' }) });
    await svc.refresh();
    expect(svc.status().line).toMatch(/ACTIVE BUT NOT LISTENING: .*EADDRINUSE/);
    expect(logs.join('\n')).toMatch(/NOT LISTENING.*EADDRINUSE/);
    expect(lan.sockets.every((s) => s.closed)).toBe(true);
  });
});

function baseDeps(lan: FakeLan, logs: string[]) {
  return {
    selfUuid: A,
    selfName: () => 'a',
    keyIdPrefix: () => 'abcdef0123456789',
    peerPort: () => 47921,
    peers: () => [{ uuid: B, pairSecret: SECRET }],
    mode: () => 'on' as DiscoveryMode,
    windowOpen: () => false,
    interfaces: () => nics('192.168.1.10'),
    categories: async () => ({ kind: 'undetectable' }) as CategoryRead,
    platform: 'linux' as NodeJS.Platform,
    now: () => NOW,
    socket: lan.factory('192.168.1.10'),
    log: (line: string) => logs.push(line),
    delay: async () => undefined,
    jitterMs: () => 0,
    random: (n: number) => Buffer.alloc(n, 5),
  };
}

describe('use A: enrolled peers', () => {
  it('B hears the announce of A and keeps a hint for A (address and port), and persists it', async () => {
    const lan = new FakeLan();
    const persisted: unknown[] = [];
    const a = machine(lan, { uuid: A, peer: B, address: '192.168.1.10', name: 'a' });
    const b = machine(lan, { uuid: B, peer: A, address: '192.168.1.11', name: 'b', persist: (h) => persisted.push(h) });
    await a.refresh();
    await b.refresh();
    await a.announce();
    await lan.settle();
    expect(b.hints(A)).toEqual([{ host: '192.168.1.10', port: 47921, seenAt: NOW }]);
    expect(persisted.length).toBeGreaterThan(0);
    expect(b.status().line).toMatch(/heard 1 of 1 peers/);
  });
  it('the announce goes to the group AND the subnet broadcast, from each active interface, and holds no uuid or name', async () => {
    const lan = new FakeLan();
    const a = machine(lan, { uuid: A, peer: B, address: '192.168.1.10', name: 'machine-a' });
    await a.refresh();
    await a.announce();
    expect(lan.sent.map((s) => s.to).sort()).toEqual(['192.168.1.255', DISCOVERY_GROUP].sort());
    for (const s of lan.sent) {
      expect(s.port).toBe(DISCOVERY_PORT);
      expect(s.packet.includes(Buffer.from('machine-a'))).toBe(false);
      expect(s.packet.includes(Buffer.from(A))).toBe(false);
    }
  });
  it('a machine with no pair secret in common gets no hint and no answer (only a scan is answered)', async () => {
    const lan = new FakeLan();
    const a = machine(lan, { uuid: A, peer: B, address: '192.168.1.10', name: 'a' });
    const stranger = machine(lan, { uuid: '33333333-3333-4333-8333-333333333333', peer: B, address: '192.168.1.12', name: 'c', peers: [] });
    await a.refresh();
    await stranger.refresh();
    await a.announce();
    await lan.settle();
    expect(stranger.hints(A)).toEqual([]);
    expect(lan.sent.filter((s) => s.from === '192.168.1.12')).toHaveLength(0);
  });
  it('a failing persist is logged and does not stop the service (I1)', async () => {
    const lan = new FakeLan();
    const logs: string[] = [];
    const a = machine(lan, { uuid: A, peer: B, address: '192.168.1.10', name: 'a' });
    const b = machine(lan, { uuid: B, peer: A, address: '192.168.1.11', name: 'b', logs, persist: () => { throw new Error('disk full'); } });
    await a.refresh();
    await b.refresh();
    await a.announce();
    await lan.settle();
    expect(logs.join('\n')).toMatch(/discovered\.json.*disk full/);
    expect(b.hints(A)).toHaveLength(1);
    await a.announce();
    await lan.settle();
  });
});

describe('use B: the scan', () => {
  it('a stranger scanning gets the name, port and key id prefix of every active machine, after a jitter, and nothing from an inactive one', async () => {
    const lan = new FakeLan();
    const delays: number[] = [];
    const a = machine(lan, { uuid: A, peer: B, address: '192.168.1.10', name: 'desk', delays, windowOpen: () => true });
    const off = machine(lan, { uuid: B, peer: A, address: '192.168.1.11', name: 'quiet', mode: 'off', windowOpen: () => true });
    await a.refresh();
    await off.refresh();
    const found = await scanLan({
      socket: lan.factory('192.168.1.50'),
      interfaces: () => nics('192.168.1.50'),
      random: (n) => Buffer.alloc(n, 9),
      listenMs: 20,
      sendAtMs: [0],
      sleep: async (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 30))),
    });
    expect(found.candidates.map((c) => `${c.name}@${c.host}:${c.port}/${c.fingerprint}`)).toEqual(['desk@192.168.1.10:47921/ABCD-EF01']);
    expect(found.omitted).toBe(0);
    expect(delays).toEqual([123]);
  });
  it('a scan with no answer is an empty list, not an error (the CLI turns it into the loud message)', async () => {
    const lan = new FakeLan();
    const found = await scanLan({ socket: lan.factory('192.168.1.50'), interfaces: () => nics('192.168.1.50'), random: (n) => Buffer.alloc(n, 9), listenMs: 10, sendAtMs: [0], sleep: async () => undefined });
    expect(found.candidates).toEqual([]);
  });
  it('a scan with no usable interface is a loud error naming the cause', async () => {
    const lan = new FakeLan();
    await expect(scanLan({ socket: lan.factory('x'), interfaces: () => ({}), random: (n) => Buffer.alloc(n, 9), listenMs: 10, sendAtMs: [0], sleep: async () => undefined })).rejects.toThrow(/no network interface.*connect this machine to the LAN/s);
  });
  it('the scan packet is the fixed 64 bytes', async () => {
    const lan = new FakeLan();
    await scanLan({ socket: lan.factory('192.168.1.50'), interfaces: () => nics('192.168.1.50'), random: (n) => Buffer.alloc(n, 9), listenMs: 5, sendAtMs: [0], sleep: async () => undefined });
    expect(lan.sent.every((s) => s.packet.length === encodeScan(Buffer.alloc(8)).length)).toBe(true);
    expect(decodeDatagram(lan.sent[0]!.packet)).toMatchObject({ ok: true, datagram: { type: 'scan' } });
  });
});

describe('use B only while an introduction window is open, never on a Public network (#399)', () => {
  const scanFrom = (lan: FakeLan) =>
    scanLan({ socket: lan.factory('192.168.1.50'), interfaces: () => nics('192.168.1.50'), random: (n) => Buffer.alloc(n, 9), listenMs: 20, sendAtMs: [0], sleep: async (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 30))) });

  it('no window: the machine is silent to a scan, even with discovery on (mode on), but still takes part in use A', async () => {
    const lan = new FakeLan();
    const a = machine(lan, { uuid: A, peer: B, address: '192.168.1.10', name: 'desk', mode: 'on' });
    const b = machine(lan, { uuid: B, peer: A, address: '192.168.1.11', name: 'bee', mode: 'on' });
    await a.refresh();
    await b.refresh();
    expect((await scanFrom(lan)).candidates).toEqual([]);
    await a.announce();
    await lan.settle();
    expect(b.hints(A)).toHaveLength(1);
  });

  it('a scan that is answered is told to the window (the live line "looked for this machine"), a scan that is not answered is not', async () => {
    const lan = new FakeLan();
    const scanned: string[] = [];
    let open = true;
    const a = machine(lan, { uuid: A, peer: B, address: '192.168.1.10', name: 'desk', mode: 'auto', windowOpen: () => open, scanned });
    await a.refresh();
    await scanFrom(lan);
    expect(scanned).toEqual(['192.168.1.50']);
    open = false;
    await scanFrom(lan);
    expect(scanned).toEqual(['192.168.1.50']);
  });

  it('window open on a private network: answered; the answer stops AT ONCE when the window closes, before the next refresh', async () => {
    const lan = new FakeLan();
    let open = true;
    const a = machine(lan, { uuid: A, peer: B, address: '192.168.1.10', name: 'desk', mode: 'auto', windowOpen: () => open });
    await a.refresh();
    expect((await scanFrom(lan)).candidates.map((c) => c.name)).toEqual(['desk']);
    open = false;
    expect((await scanFrom(lan)).candidates).toEqual([]);
  });

  it('Windows, the network is Public: the scan is NOT answered during a window (mode auto and mode on), and the note tells to use join --via', async () => {
    for (const mode of ['auto', 'on'] as const) {
      const lan = new FakeLan();
      const a = machine(lan, { uuid: A, peer: B, address: '192.168.1.10', name: 'desk', mode, platform: 'win32', windowOpen: () => true, categories: { kind: 'known', byAlias: new Map([['Ethernet', 0]]) } });
      await a.refresh();
      expect((await scanFrom(lan)).candidates).toEqual([]);
      expect(await a.scanNote()).toMatch(/public network.*Ethernet.*machine join --via <address>/);
    }
  });

  it('Windows, Private network, window open: answered, no note', async () => {
    const lan = new FakeLan();
    const a = machine(lan, { uuid: A, peer: B, address: '192.168.1.10', name: 'desk', mode: 'auto', platform: 'win32', windowOpen: () => true, categories: { kind: 'known', byAlias: new Map([['Ethernet', 1]]) } });
    await a.refresh();
    expect((await scanFrom(lan)).candidates.map((c) => c.name)).toEqual(['desk']);
    expect(await a.scanNote()).toBeUndefined();
  });

  it('Windows, category unreadable: fails closed (no answer) and the note carries the cause', async () => {
    const lan = new FakeLan();
    const a = machine(lan, { uuid: A, peer: B, address: '192.168.1.10', name: 'desk', mode: 'auto', platform: 'win32', windowOpen: () => true, categories: { kind: 'unknown', cause: 'powershell not found' } });
    await a.refresh();
    expect((await scanFrom(lan)).candidates).toEqual([]);
    expect(await a.scanNote()).toMatch(/powershell not found/);
  });

  it('Linux with a public address: no answer and a note; with a private one: answered', async () => {
    const lan = new FakeLan();
    const wide: NetworkInterfacesShape = { eth0: [{ address: '8.8.4.4', netmask: '255.255.255.0', family: 'IPv4', internal: false }] };
    const logs: string[] = [];
    const a = createDiscoveryService({ ...baseDeps(lan, logs), socket: lan.factory('8.8.4.4'), interfaces: () => wide, windowOpen: () => true });
    await a.refresh();
    const found = await scanLan({ socket: lan.factory('8.8.4.50'), interfaces: () => ({ eth0: [{ address: '8.8.4.50', netmask: '255.255.255.0', family: 'IPv4', internal: false }] }), random: (n) => Buffer.alloc(n, 9), listenMs: 20, sendAtMs: [0], sleep: async (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 30))) });
    expect(found.candidates).toEqual([]);
    expect(await a.scanNote()).toMatch(/public network.*eth0.*join --via/);
  });

  it('without a window there is no note (nothing is scanned anyway)', async () => {
    const lan = new FakeLan();
    const a = machine(lan, { uuid: A, peer: B, address: '192.168.1.10', name: 'desk', mode: 'on', platform: 'win32', categories: { kind: 'known', byAlias: new Map([['Ethernet', 0]]) } });
    await a.refresh();
    expect(await a.scanNote()).toBeUndefined();
  });
});

describe('a damaged mode file', () => {
  it('closes the socket and says so in the status line and the log, never "off" or "auto" silently', async () => {
    const lan = new FakeLan();
    const logs: string[] = [];
    let broken = false;
    const svc = createDiscoveryService({
      ...baseDeps(lan, logs),
      mode: () => {
        if (broken) {
          throw new Error('C:/x/discovery.json cannot be used (not valid JSON): run `machine discovery enable` to write it again');
        }
        return 'on';
      },
    });
    await svc.refresh();
    expect(lan.sockets.filter((s) => s.bound)).toHaveLength(1);
    broken = true;
    await svc.refresh();
    expect(lan.sockets.every((s) => s.closed)).toBe(true);
    expect(svc.status().line).toMatch(/^discovery: ERROR.*discovery\.json.*machine discovery enable/);
    expect(logs.join('\n')).toMatch(/discovery: ERROR.*discovery\.json/);
  });
});

describe('review N3 and N5', () => {
  it('N3: answers with another nonce are never stored, and at most 256 valid ones are (the rest is counted as omitted)', async () => {
    const lan = new FakeLan();
    const answerFor = (nonce: Buffer, i: number) => encodeScanAnswer({ nonce, port: 40000 + (i % 1000), keyIdPrefix: 'abcdef0123456789', name: 'x' + i });
    const wide: NetworkInterfacesShape = { Ethernet: [{ address: '192.168.1.50', netmask: '255.255.0.0', family: 'IPv4', internal: false }] };
    const scanner = lan.factory('192.168.1.50');
    const found = await scanLan({
      socket: () => {
        const s = scanner() as FakeSocket;
        const send = s.send.bind(s);
        s.send = async (packet, port, to) => {
          await send(packet, port, to);
          const decoded = decodeDatagram(packet);
          if (!decoded.ok || decoded.datagram.type !== 'scan') {
            return;
          }
          const nonce = decoded.datagram.nonce;
          const deliver = (s as unknown as { cb: (m: Buffer, a: string, p: number) => void }).cb;
          // 600 answers of another scan first, then 300 right ones from distinct on-link hosts of 3 ranges.
          for (let i = 0; i < 600; i++) deliver(answerFor(Buffer.alloc(8, 1), i), `192.168.9.${(i % 200) + 1}`, 47921);
          for (let i = 0; i < 300; i++) deliver(answerFor(nonce, i), `192.168.${(i % 3) + 1}.${(i % 100) + 100}`, 47921);
        };
        return s;
      },
      interfaces: () => wide,
      random: (n) => Buffer.alloc(n, 9),
      listenMs: 5,
      sendAtMs: [0],
      sleep: async () => undefined,
    });
    expect(found.candidates.every((c) => !c.host.startsWith('192.168.9.'))).toBe(true);
    expect(found.candidates.length).toBeLessThanOrEqual(16);
    expect(found.candidates.length + found.omitted).toBeLessThanOrEqual(256);
    expect(found.candidates.length + found.omitted).toBeGreaterThan(200);
  });
  it('N5: the once-a-minute log table is bounded and evicts the oldest kind', () => {
    let t = NOW;
    const lines: string[] = [];
    const gate = createOnceLog(() => t, (l) => lines.push(l));
    for (let i = 0; i < 1000; i++) gate.say(`send:10.0.${i >> 8}.${i & 255}`, `line ${i}`);
    expect(lines).toHaveLength(1000);
    expect(gate.size()).toBeLessThanOrEqual(64);
    gate.say('send:10.0.3.231', 'again');
    expect(lines).toHaveLength(1000);
    gate.say('send:10.0.0.0', 'old, evicted: says again');
    expect(lines).toHaveLength(1001);
    t += 61_000;
    gate.say('send:10.0.3.231', 'a minute later');
    expect(lines).toHaveLength(1002);
  });
});
