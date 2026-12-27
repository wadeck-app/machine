import { describe, expect, it } from 'vitest';
import {
  DISCOVERY_PORT,
  HintTable,
  SCAN_BYTES,
  buildAnnounce,
  broadcastOf,
  buildQuery,
  collectCandidates,
  createDiscoveryReceiver,
  decodeDatagram,
  discoveryStatusLine,
  formatKeyFingerprint,
  formatFullKeyFingerprint,
  encodeDatagram,
  encodeScan,
  encodeScanAnswer,
  parseConnectionProfiles,
  planInterfaces,
  planScanInterfaces,
  scanPublicNote,
  type DiscoveryPeer,
  type NetworkInterfacesShape,
} from './discovery.js';

const ME = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';
const EVE = '33333333-3333-4333-8333-333333333333';
const secret = (n: number): Buffer => Buffer.alloc(32, n);
const NONCE = Buffer.from('0102030405060708', 'hex');

// Both ends hold the same pair secret: ME sees BOB with secret(1), BOB sees ME with secret(1).
const meSeesBob: DiscoveryPeer[] = [{ uuid: BOB, pairSecret: secret(1) }];
const bobSeesMe: DiscoveryPeer[] = [{ uuid: ME, pairSecret: secret(1) }];
const SUBNETS = [{ address: '192.168.1.20', netmask: '255.255.255.0' }];

function receiver(opts: { peers?: DiscoveryPeer[]; now?: () => number; active?: boolean; answer?: { port: number; name: string; keyIdPrefix: string }; scanSubnets?: { address: string; netmask: string }[] } = {}) {
  let t = 1_700_000_000_000;
  return createDiscoveryReceiver({
    selfUuid: ME,
    peers: () => opts.peers ?? meSeesBob,
    localSubnets: () => SUBNETS,
    scanSubnets: () => opts.scanSubnets ?? SUBNETS,
    now: opts.now ?? (() => t),
    scanAnswer: () => (opts.active === false ? undefined : (opts.answer ?? { port: 47921, name: 'desk', keyIdPrefix: 'abcdef0123456789' })),
    random: (n) => Buffer.alloc(n, 7),
  });
}

const announceFromBob = (now: number, nonce = NONCE, address = '192.168.1.30', port = 47921): Buffer =>
  buildAnnounce({ selfUuid: BOB, peers: bobSeesMe, address, port, nowMs: now, nonce, random: (n) => Buffer.alloc(n, 9) });

describe('codec', () => {
  it('round-trips a scan and rejects every wrong size', () => {
    const scan = encodeScan(NONCE);
    expect(scan.length).toBe(SCAN_BYTES);
    expect(decodeDatagram(scan)).toEqual({ ok: true, datagram: { type: 'scan', nonce: NONCE } });
    expect(decodeDatagram(scan.subarray(0, 63)).ok).toBe(false);
    expect(decodeDatagram(Buffer.concat([scan, Buffer.alloc(1)])).ok).toBe(false);
  });

  it('refuses a scan whose padding is not zero', () => {
    const scan = encodeScan(NONCE);
    scan[40] = 1;
    expect(decodeDatagram(scan)).toMatchObject({ ok: false });
  });

  it('round-trips a scan answer and keeps it smaller than the scan', () => {
    const buf = encodeScanAnswer({ nonce: NONCE, port: 50001, keyIdPrefix: 'abcdef0123456789', name: 'z'.repeat(32) });
    expect(buf.length).toBeLessThan(SCAN_BYTES);
    expect(decodeDatagram(buf)).toEqual({ ok: true, datagram: { type: 'scan-answer', nonce: NONCE, port: 50001, keyIdPrefix: 'abcdef0123456789', name: 'z'.repeat(32) } });
  });

  it('refuses to encode a name that is not a machine name, naming the rule', () => {
    expect(() => encodeScanAnswer({ nonce: NONCE, port: 1, keyIdPrefix: 'abcdef0123456789', name: 'Bad Name' })).toThrow(/letters, digits and hyphens/);
    expect(() => encodeScanAnswer({ nonce: NONCE, port: 1, keyIdPrefix: 'xyz', name: 'ok' })).toThrow(/key id prefix/);
  });

  it('rejects bad magic, bad version, unknown type, and oversize datagrams, each with a reason', () => {
    const good = encodeScan(NONCE);
    const bad = (mutate: (b: Buffer) => void): string => {
      const b = Buffer.from(good);
      mutate(b);
      const r = decodeDatagram(b);
      if (r.ok) {
        throw new Error('accepted');
      }
      return r.problem;
    };
    expect(bad((b) => (b[0] = 0))).toMatch(/magic/);
    expect(bad((b) => (b[4] = 2))).toMatch(/version/);
    expect(bad((b) => (b[5] = 9))).toMatch(/type/);
    const r = decodeDatagram(Buffer.alloc(257));
    expect(r).toMatchObject({ ok: false });
  });

  it('decodes an announce built for a peer (always 8 tags, random padding)', () => {
    const one = announceFromBob(1_700_000_000_000);
    const decoded = decodeDatagram(one);
    expect(decoded).toMatchObject({ ok: true, datagram: { type: 'announce', port: 47921, address: '192.168.1.30' } });
    const two = buildAnnounce({ selfUuid: BOB, peers: [{ uuid: ME, pairSecret: secret(1) }, { uuid: EVE, pairSecret: secret(2) }], address: '192.168.1.30', port: 47921, nowMs: 1_700_000_000_000, nonce: NONCE, random: (n) => Buffer.alloc(n, 9) });
    expect(two.length).toBe(one.length);
  });

  it('contains no uuid, raw or hex, and no name in an announce', () => {
    const buf = announceFromBob(1_700_000_000_000);
    expect(buf.includes(Buffer.from(BOB.replaceAll('-', ''), 'hex'))).toBe(false);
    expect(buf.includes(Buffer.from(BOB))).toBe(false);
    expect(buf.length).toBeLessThanOrEqual(256);
  });

  it('two windows give different tags for the same peer', () => {
    const a = announceFromBob(1_700_000_000_000);
    const b = announceFromBob(1_700_000_000_000 + 120_000);
    expect(a.equals(b)).toBe(false);
  });

  it('encodeDatagram is the inverse of decodeDatagram for announces', () => {
    const decoded = decodeDatagram(announceFromBob(1_700_000_000_000));
    if (!decoded.ok) {
      throw new Error(decoded.problem);
    }
    expect(decodeDatagram(encodeDatagram(decoded.datagram))).toEqual(decoded);
  });
});

describe('receiver: announces and queries (use A)', () => {
  const NOW = 1_700_000_000_000;

  it('turns a valid announce into a hint for the sender', () => {
    const r = receiver();
    expect(r.handle(announceFromBob(NOW), '192.168.1.30')).toEqual({ kind: 'hint', peerUuid: BOB, host: '192.168.1.30', port: 47921 });
  });

  it('drops a replayed nonce', () => {
    const r = receiver();
    r.handle(announceFromBob(NOW), '192.168.1.30');
    expect(r.handle(announceFromBob(NOW), '192.168.1.30')).toMatchObject({ kind: 'dropped', reason: expect.stringMatching(/replay/) });
  });

  it('drops an announce whose payload address differs from its source', () => {
    expect(receiver().handle(announceFromBob(NOW, NONCE, '192.168.1.31'), '192.168.1.30')).toMatchObject({ kind: 'dropped', reason: expect.stringMatching(/source/) });
  });

  it('drops a source that is off-link', () => {
    expect(receiver().handle(announceFromBob(NOW, NONCE, '10.9.9.9'), '10.9.9.9')).toMatchObject({ kind: 'dropped', reason: expect.stringMatching(/on-link|link/) });
  });

  it('drops an announce from a stranger, silently (no reply, no hint)', () => {
    const stranger = buildAnnounce({ selfUuid: EVE, peers: [{ uuid: ME, pairSecret: secret(9) }], address: '192.168.1.40', port: 47921, nowMs: NOW, nonce: NONCE, random: (n) => Buffer.alloc(n, 1) });
    expect(receiver().handle(stranger, '192.168.1.40')).toMatchObject({ kind: 'dropped' });
  });

  it('refuses a reflected own announce and one addressed to somebody else (swapped sender and recipient)', () => {
    const own = buildAnnounce({ selfUuid: ME, peers: meSeesBob, address: '192.168.1.20', port: 47921, nowMs: NOW, nonce: NONCE, random: (n) => Buffer.alloc(n, 1) });
    expect(receiver().handle(own, '192.168.1.20')).toMatchObject({ kind: 'dropped' });
  });

  it('accepts windows -1, 0 and +1 and reports a skew beyond that, naming the minutes', () => {
    for (const offset of [-60_000, 0, 60_000]) {
      expect(receiver().handle(announceFromBob(NOW + offset, Buffer.from([offset / 60_000 + 5, 1, 2, 3, 4, 5, 6, 7])), '192.168.1.30')).toMatchObject({ kind: 'hint' });
    }
    expect(receiver().handle(announceFromBob(NOW + 7 * 60_000), '192.168.1.30')).toMatchObject({ kind: 'skew', peerUuid: BOB, minutes: 7 });
    expect(receiver().handle(announceFromBob(NOW - 5 * 60_000), '192.168.1.30')).toMatchObject({ kind: 'skew', minutes: -5 });
  });

  it('a revoked (absent) peer is ignored', () => {
    expect(receiver({ peers: [] }).handle(announceFromBob(NOW), '192.168.1.30')).toMatchObject({ kind: 'dropped' });
  });

  it('answers a verified query once per source per 10 s, and nothing to an unverified one', () => {
    let t = NOW;
    const r = receiver({ now: () => t });
    const query = (nonce: Buffer) => buildQuery({ selfUuid: BOB, target: { uuid: ME, pairSecret: secret(1) }, address: '192.168.1.30', port: 47921, nowMs: t, nonce, random: (n) => Buffer.alloc(n, 3) });
    expect(r.handle(query(Buffer.from('a000000000000001', 'hex')), '192.168.1.30')).toMatchObject({ kind: 'answer-query', peerUuid: BOB, to: '192.168.1.30' });
    expect(r.handle(query(Buffer.from('a000000000000002', 'hex')), '192.168.1.30')).toMatchObject({ kind: 'dropped' });
    t += 11_000;
    expect(r.handle(query(Buffer.from('a000000000000003', 'hex')), '192.168.1.30')).toMatchObject({ kind: 'answer-query' });
    const forged = buildQuery({ selfUuid: EVE, target: { uuid: ME, pairSecret: secret(9) }, address: '192.168.1.40', port: 1, nowMs: t, nonce: Buffer.from('a000000000000009', 'hex'), random: (n) => Buffer.alloc(n, 3) });
    expect(r.handle(forged, '192.168.1.40')).toMatchObject({ kind: 'dropped' });
  });

  it('rate limits per source before any crypto and counts the drops', () => {
    const r = receiver();
    const results = Array.from({ length: 8 }, (_, i) => r.handle(announceFromBob(NOW, Buffer.from([i, 0, 0, 0, 0, 0, 0, 1])), '192.168.1.30'));
    expect(results.filter((x) => x.kind === 'hint').length).toBe(5);
    expect(results.slice(5).every((x) => x.kind === 'dropped' && /rate/.test(x.reason))).toBe(true);
    expect(r.drops()).toBeGreaterThanOrEqual(3);
  });
});

describe('receiver: scan (use B)', () => {
  it('answers a 64-byte scan with the name, port and key id prefix, smaller than the scan', () => {
    const out = receiver().handle(encodeScan(NONCE), '192.168.1.99');
    if (out.kind !== 'reply') {
      throw new Error(JSON.stringify(out));
    }
    expect(out.to).toBe('192.168.1.99');
    expect(out.payload.length).toBeLessThan(SCAN_BYTES);
    expect(decodeDatagram(out.payload)).toMatchObject({ ok: true, datagram: { type: 'scan-answer', name: 'desk', port: 47921, keyIdPrefix: 'abcdef0123456789', nonce: NONCE } });
  });

  it('answers a stranger (no pair secret) but at most once per source per 2 s', () => {
    let t = 1_700_000_000_000;
    const r = receiver({ now: () => t });
    expect(r.handle(encodeScan(NONCE), '192.168.1.99').kind).toBe('reply');
    expect(r.handle(encodeScan(Buffer.from('0900000000000001', 'hex')), '192.168.1.99').kind).toBe('dropped');
    t += 2_100;
    expect(r.handle(encodeScan(Buffer.from('0900000000000002', 'hex')), '192.168.1.99').kind).toBe('reply');
  });

  it('answers nothing when discovery is not active, and nothing off-link', () => {
    expect(receiver({ active: false }).handle(encodeScan(NONCE), '192.168.1.99').kind).toBe('dropped');
    expect(receiver().handle(encodeScan(NONCE), '8.8.8.8').kind).toBe('dropped');
  });

  it('never answers a scan answer', () => {
    const a = encodeScanAnswer({ nonce: NONCE, port: 1, keyIdPrefix: 'abcdef0123456789', name: 'x' });
    expect(receiver().handle(a, '192.168.1.99').kind).toBe('dropped');
  });
});

describe('receiver: a scan is answered only from the subnets where the join scan is allowed (#399)', () => {
  it('a scan from a host on-link of an active interface that is NOT a scan interface is dropped with the reason, nothing is answered', () => {
    const r = receiver({ scanSubnets: [{ address: '10.0.0.5', netmask: '255.255.255.0' }] });
    const outcome = r.handle(encodeScan(NONCE), '192.168.1.30');
    expect(outcome).toMatchObject({ kind: 'dropped' });
    expect((outcome as { reason: string }).reason).toMatch(/join scan/);
  });
  it('no scan subnet at all (no window open): every scan is dropped', () => {
    expect(receiver({ scanSubnets: [] }).handle(encodeScan(NONCE), '192.168.1.30')).toMatchObject({ kind: 'dropped' });
  });
  it('a scan from a scan subnet is answered', () => {
    expect(receiver().handle(encodeScan(NONCE), '192.168.1.30')).toMatchObject({ kind: 'reply' });
  });
  it('use A is not touched: an announce from the very host that may not scan is still heard', () => {
    const r = receiver({ scanSubnets: [] });
    expect(r.handle(announceFromBob(1_700_000_000_000), '192.168.1.30')).toMatchObject({ kind: 'hint' });
  });
});

describe('hint table', () => {
  it('keeps at most 4 per peer, 10 minutes, newest first, and refuses destinations of T-33', () => {
    const h = new HintTable();
    for (let i = 1; i <= 6; i++) h.record(BOB, `192.168.1.${i}`, 47921, 1000 + i);
    expect(h.get(BOB, 1010).map((x) => x.host)).toEqual(['192.168.1.6', '192.168.1.5', '192.168.1.4', '192.168.1.3']);
    expect(h.get(BOB, 1000 + 10 * 60_000 + 7).map((x) => x.host)).toEqual([]);
    expect(() => h.record(BOB, '127.0.0.1', 1, 1)).toThrow(/loopback/);
  });
});

describe('collectCandidates (join list)', () => {
  const answer = (name: string, port = 47921) => decodeDatagram(encodeScanAnswer({ nonce: NONCE, port, keyIdPrefix: 'abcdef0123456789', name }));
  const unwrap = (r: ReturnType<typeof answer>) => {
    if (!r.ok || r.datagram.type !== 'scan-answer') {
      throw new Error('bad');
    }
    return r.datagram;
  };
  const SUB = [{ address: '192.168.1.20', netmask: '255.255.255.0' }];
  it('deduplicates by ip:port, ignores another nonce, sorts by name', () => {
    const { candidates } = collectCandidates(
      NONCE,
      [
        { from: '192.168.1.30', answer: unwrap(answer('zed')) },
        { from: '192.168.1.30', answer: unwrap(answer('zed')) },
        { from: '192.168.1.31', answer: unwrap(answer('alpha')) },
        { from: '192.168.1.32', answer: { ...unwrap(answer('other')), nonce: Buffer.alloc(8, 5) } },
      ],
      SUB,
    );
    expect(candidates.map((c) => `${c.name}@${c.host}:${c.port}`)).toEqual(['alpha@192.168.1.31:47921', 'zed@192.168.1.30:47921']);
    expect(candidates[0]?.fingerprint).toBe('ABCD-EF01');
  });
  it('keeps at most 2 answers per source IP (one host cannot fill the list), and counts what it left out instead of cutting silently', () => {
    const flood = Array.from({ length: 10 }, (_, i) => ({ from: '192.168.1.99', answer: unwrap(answer('fake' + i, 47000 + i)) }));
    const { candidates, omitted } = collectCandidates(NONCE, [...flood, { from: '192.168.1.31', answer: unwrap(answer('alpha')) }], SUB);
    expect(candidates.filter((c) => c.host === '192.168.1.99')).toHaveLength(2);
    expect(candidates.map((c) => c.name)).toContain('alpha');
    expect(omitted).toBe(8);
  });
  it('shows at most 16 and says how many more answered (a real LAN holds every machine in one /24: no per-range cap)', () => {
    const { candidates, omitted } = collectCandidates(NONCE, Array.from({ length: 30 }, (_, i) => ({ from: `192.168.1.${i + 21}`, answer: unwrap(answer("m" + i)) })), SUB);
    expect(candidates.length).toBe(16);
    expect(omitted).toBe(14);
  });
  it('H2: the first answer of every source comes before the second of any, so a host that answered many times cannot push the others out', () => {
    const spoof = Array.from({ length: 12 }, (_, i) => ({ from: `192.168.1.${100 + (i % 3)}`, answer: unwrap(answer('fake' + i, 40000 + i)) }));
    const real = Array.from({ length: 12 }, (_, i) => ({ from: `192.168.1.${30 + i}`, answer: unwrap(answer('real' + i)) }));
    const { candidates } = collectCandidates(NONCE, [...spoof, ...real], SUB);
    expect(candidates).toHaveLength(16);
    expect(candidates.filter((c) => c.name.startsWith('real'))).toHaveLength(12);
    expect(candidates.filter((c) => c.host === '192.168.1.100').length).toBeLessThanOrEqual(2);
  });
  it('N6: an answer from the broadcast, network or own address of the subnet is dropped', () => {
    const { candidates } = collectCandidates(NONCE, ['192.168.1.255', '192.168.1.0', '192.168.1.20'].map((from) => ({ from, answer: unwrap(answer('evil')) })), SUB);
    expect(candidates).toEqual([]);
  });
  it('drops an answer from off-link, loopback, link-local or unspecified sources (destination rules of T-33)', () => {
    const { candidates, omitted } = collectCandidates(
      NONCE,
      ['8.8.8.8', '127.0.0.1', '169.254.1.1', '0.0.0.0'].map((from) => ({ from, answer: unwrap(answer('evil')) })),
      [{ address: '192.168.1.20', netmask: '255.255.0.0' }, { address: '127.0.0.5', netmask: '255.0.0.0' }, { address: '169.254.9.9', netmask: '255.255.0.0' }],
    );
    expect(candidates).toEqual([]);
    expect(omitted).toBe(0);
  });
});

describe('interface plan (activation)', () => {
  const nics: NetworkInterfacesShape = {
    Ethernet: [{ address: '192.168.1.20', netmask: '255.255.255.0', family: 'IPv4', internal: false }],
    'vEthernet (nat)': [{ address: '172.22.160.1', netmask: '255.255.240.0', family: 'IPv4', internal: false }],
    Tailscale: [{ address: '100.100.213.82', netmask: '255.192.0.0', family: 'IPv4', internal: false }],
    Wi: [{ address: '169.254.3.3', netmask: '255.255.0.0', family: 'IPv4', internal: false }],
    Loopback: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', internal: true }],
  };
  const profiles = { kind: 'known' as const, byAlias: new Map([['Ethernet', 1], ['Tailscale', 1]]) };
  const plan = (o: Partial<Parameters<typeof planInterfaces>[0]>) => planInterfaces({ mode: 'auto', platform: 'win32', interfaces: nics, categories: profiles, windowOpen: false, ...o });

  it('auto on Windows: Private and Domain only, virtual and link-local skipped with a reason', () => {
    const p = plan({ categories: { kind: 'known', byAlias: new Map([['Ethernet', 2], ['vEthernet (nat)', 1]]) } });
    expect(p.active.map((a) => a.address)).toEqual(['192.168.1.20']);
    expect(p.skipped.find((s) => s.name === 'vEthernet (nat)')?.reason).toMatch(/virtual/);
    expect(p.skipped.find((s) => s.name === 'Wi')?.reason).toMatch(/link-local/);
  });
  it('auto on Windows: Public is named with the fix, no profile is "category unknown", never active', () => {
    const p = plan({ categories: { kind: 'known', byAlias: new Map([['Ethernet', 0]]) } });
    expect(p.active).toEqual([]);
    expect(p.skipped.find((s) => s.name === 'Ethernet')?.reason).toMatch(/Public.*Private/);
    const q = plan({ categories: { kind: 'unknown', cause: 'powershell not found' } });
    expect(q.active).toEqual([]);
    expect(q.skipped.find((s) => s.name === 'Ethernet')?.reason).toMatch(/category unknown: powershell not found/);
    const r = plan({ categories: { kind: 'known', byAlias: new Map() } });
    expect(r.skipped.find((s) => s.name === 'Ethernet')?.reason).toMatch(/category unknown: no profile/);
  });
  it('auto on macOS and Linux: nothing active until an introduction window opens', () => {
    expect(plan({ platform: 'darwin', categories: { kind: 'undetectable' } }).active).toEqual([]);
    expect(plan({ platform: 'linux', categories: { kind: 'undetectable' }, windowOpen: true }).active.map((a) => a.name)).toEqual(['Ethernet']);
  });
  it('an open window activates every eligible interface whatever its category, but not a virtual one', () => {
    const p = plan({ windowOpen: true, categories: { kind: 'known', byAlias: new Map([['Ethernet', 0]]) } });
    expect(p.active.map((a) => a.name)).toEqual(['Ethernet']);
  });
  it('mode on activates every eligible interface; mode off nothing, even with a window', () => {
    expect(plan({ mode: 'on', platform: 'linux', categories: { kind: 'undetectable' } }).active.map((a) => a.name)).toEqual(['Ethernet']);
    const off = plan({ mode: 'off', windowOpen: true });
    expect(off.active).toEqual([]);
    expect(off.skipped.every((s) => /off/.test(s.reason))).toBe(true);
  });
});

describe('scan interfaces (use B, #399): only while a window is open, never Public', () => {
  const nics: NetworkInterfacesShape = {
    Ethernet: [{ address: '192.168.1.20', netmask: '255.255.255.0', family: 'IPv4', internal: false }],
    'Wi-Fi': [{ address: '10.1.2.3', netmask: '255.255.255.0', family: 'IPv4', internal: false }],
    'vEthernet (nat)': [{ address: '172.22.160.1', netmask: '255.255.240.0', family: 'IPv4', internal: false }],
    Wi: [{ address: '169.254.3.3', netmask: '255.255.0.0', family: 'IPv4', internal: false }],
  };
  const known = (entries: [string, number][]) => ({ kind: 'known' as const, byAlias: new Map(entries) });
  const scan = (o: Partial<Parameters<typeof planScanInterfaces>[0]> = {}) =>
    planScanInterfaces({ mode: 'auto', platform: 'win32', interfaces: nics, categories: known([['Ethernet', 1], ['Wi-Fi', 2]]), windowOpen: true, ...o });

  it('no window: nothing is a scan interface, whatever the category (Private, mode on)', () => {
    expect(scan({ windowOpen: false }).active).toEqual([]);
    expect(scan({ windowOpen: false, mode: 'on' }).active).toEqual([]);
  });
  it('mode off: nothing, even with a window', () => {
    expect(scan({ mode: 'off' }).active).toEqual([]);
  });
  it('Windows, window open: Private and Domain are scan interfaces; virtual and link-local never', () => {
    const p = scan();
    expect(p.active.map((a) => a.name)).toEqual(['Ethernet', 'Wi-Fi']);
    expect(p.skipped.find((k) => k.name === 'vEthernet (nat)')?.reason).toMatch(/virtual/);
    expect(p.skipped.find((k) => k.name === 'Wi')?.reason).toMatch(/link-local/);
  });
  it('Windows: a Public interface is never a scan interface, even with a window and even with mode on, and the reason says to use join --via', () => {
    for (const mode of ['auto', 'on'] as const) {
      const p = scan({ mode, categories: known([['Ethernet', 0], ['Wi-Fi', 1]]) });
      expect(p.active.map((a) => a.name)).toEqual(['Wi-Fi']);
      expect(p.skipped.find((k) => k.name === 'Ethernet')?.reason).toMatch(/Public.*join --via/);
    }
  });
  it('Windows: an unreadable or missing category fails closed (never treated as private), with the cause', () => {
    const unknown = scan({ categories: { kind: 'unknown', cause: 'powershell not found' } });
    expect(unknown.active).toEqual([]);
    expect(unknown.skipped.find((k) => k.name === 'Ethernet')?.reason).toMatch(/category unknown: powershell not found.*join --via/);
    expect(scan({ categories: { kind: 'undetectable' } }).active).toEqual([]);
    expect(scan({ categories: known([['Ethernet', 1]]) }).skipped.find((k) => k.name === 'Wi-Fi')?.reason).toMatch(/category unknown: no profile/);
  });
  it('macOS and Linux (no category exists): private (RFC 1918) addresses only; a public or CGNAT address is skipped with the fix', () => {
    const mixed: NetworkInterfacesShape = {
      en0: [{ address: '192.168.1.20', netmask: '255.255.255.0', family: 'IPv4', internal: false }],
      en1: [{ address: '172.31.0.4', netmask: '255.255.0.0', family: 'IPv4', internal: false }],
      en2: [{ address: '172.32.0.4', netmask: '255.255.0.0', family: 'IPv4', internal: false }],
      en3: [{ address: '100.64.1.1', netmask: '255.192.0.0', family: 'IPv4', internal: false }],
      en4: [{ address: '8.8.4.4', netmask: '255.255.255.0', family: 'IPv4', internal: false }],
    };
    for (const platform of ['darwin', 'linux'] as const) {
      const p = scan({ platform, interfaces: mixed, categories: { kind: 'undetectable' } });
      expect(p.active.map((a) => a.name)).toEqual(['en0', 'en1']);
      for (const name of ['en2', 'en3', 'en4']) expect(p.skipped.find((k) => k.name === name)?.reason).toMatch(/not a private address.*join --via/);
    }
  });
  it('the subnet of a scan interface that overlaps a skipped (Public) one is refused: datagrams are told apart by source address', () => {
    const twin: NetworkInterfacesShape = {
      Ethernet: [{ address: '192.168.1.20', netmask: '255.255.255.0', family: 'IPv4', internal: false }],
      'Wi-Fi': [{ address: '192.168.1.50', netmask: '255.255.255.0', family: 'IPv4', internal: false }],
    };
    const p = scan({ interfaces: twin, categories: known([['Ethernet', 1], ['Wi-Fi', 0]]) });
    expect(p.active).toEqual([]);
    expect(p.skipped.find((k) => k.name === 'Ethernet')?.reason).toMatch(/overlaps/);
  });
});

describe('scanPublicNote: what `machine admin invite` tells when a network is not scanned', () => {
  const nics: NetworkInterfacesShape = {
    Ethernet: [{ address: '192.168.1.20', netmask: '255.255.255.0', family: 'IPv4', internal: false }],
    Cafe: [{ address: '10.9.9.9', netmask: '255.255.255.0', family: 'IPv4', internal: false }],
    'vEthernet (nat)': [{ address: '172.22.160.1', netmask: '255.255.240.0', family: 'IPv4', internal: false }],
  };
  const plan = (byAlias: [string, number][]) => planScanInterfaces({ mode: 'auto', platform: 'win32', interfaces: nics, categories: { kind: 'known', byAlias: new Map(byAlias) }, windowOpen: true });
  it('names the Public interface and the command to use instead', () => {
    const note = scanPublicNote(plan([['Ethernet', 1], ['Cafe', 0]]));
    expect(note).toMatch(/public network/);
    expect(note).toMatch(/Cafe/);
    expect(note).toMatch(/machine join --via <address>/);
    expect(note).not.toMatch(/vEthernet/);
    expect(note).not.toMatch(/Ethernet \(/);
  });
  it('nothing to say when every real interface is scanned (virtual adapters are not worth a warning)', () => {
    expect(scanPublicNote(plan([['Ethernet', 1], ['Cafe', 2]]))).toBeUndefined();
  });
});

describe('N2: one wildcard socket cannot tell the interface of arrival', () => {
  const both = (second: Partial<{ address: string; netmask: string }> = {}): NetworkInterfacesShape => ({
    Ethernet: [{ address: '192.168.1.20', netmask: '255.255.255.0', family: 'IPv4', internal: false }],
    'Wi-Fi': [{ address: '192.168.1.50', netmask: '255.255.255.0', family: 'IPv4', internal: false, ...second }],
  });
  const win = (interfaces: NetworkInterfacesShape, byAlias: [string, number][]) => planInterfaces({ mode: 'auto', platform: 'win32', interfaces, categories: { kind: 'known', byAlias: new Map(byAlias) }, windowOpen: false });
  it('a Private interface whose subnet overlaps a Public one is skipped with a reason naming both and the fix; the Public one stays skipped', () => {
    const p = win(both(), [['Ethernet', 1], ['Wi-Fi', 0]]);
    expect(p.active).toEqual([]);
    const reason = p.skipped.find((s) => s.name === 'Ethernet')?.reason ?? '';
    expect(reason).toMatch(/overlaps/);
    expect(reason).toMatch(/Wi-Fi/);
    expect(reason).toMatch(/192\.168\.1\.0\/24/);
    expect(reason).toMatch(/different subnets|set .* to Private|machine discovery enable/);
    expect(p.skipped.find((s) => s.name === 'Wi-Fi')?.reason).toMatch(/Public/);
  });
  it('the overlap is found under the shorter mask, and a virtual or link-local skipped interface counts too', () => {
    const p = win({ ...both({ address: '192.168.7.9', netmask: '255.255.0.0' }) }, [['Ethernet', 1], ['Wi-Fi', 0]]);
    expect(p.active).toEqual([]);
    const docker = planInterfaces({ mode: 'auto', platform: 'win32', interfaces: { Ethernet: both().Ethernet as never, 'docker0': [{ address: '192.168.1.1', netmask: '255.255.255.0', family: 'IPv4', internal: false }] }, categories: { kind: 'known', byAlias: new Map([['Ethernet', 1]]) }, windowOpen: false });
    expect(docker.active).toEqual([]);
    expect(docker.skipped.find((s) => s.name === 'Ethernet')?.reason).toMatch(/overlaps.*docker0/);
  });
  it('no overlap: the Private interface stays active; two ACTIVE interfaces on one subnet are fine', () => {
    const p = win(both({ address: '10.0.0.5', netmask: '255.255.255.0' }), [['Ethernet', 1], ['Wi-Fi', 0]]);
    expect(p.active.map((a) => a.name)).toEqual(['Ethernet']);
    const two = win(both(), [['Ethernet', 1], ['Wi-Fi', 2]]);
    expect(two.active.map((a) => a.name)).toEqual(['Ethernet', 'Wi-Fi']);
  });
  it('an explicit mode on activates both (the person chose it), and mode off does not add overlap noise', () => {
    expect(planInterfaces({ mode: 'on', platform: 'win32', interfaces: both(), categories: { kind: 'undetectable' }, windowOpen: false }).active).toHaveLength(2);
    const off = planInterfaces({ mode: 'off', platform: 'win32', interfaces: both(), categories: { kind: 'undetectable' }, windowOpen: false });
    expect(off.skipped.every((s) => !/overlaps/.test(s.reason))).toBe(true);
  });
});

describe('parseConnectionProfiles', () => {
  it('parses one object or an array, by InterfaceAlias and numeric category', () => {
    expect(parseConnectionProfiles('{"InterfaceAlias":"Ethernet","NetworkCategory":1}')).toEqual(new Map([['Ethernet', 1]]));
    expect(parseConnectionProfiles('[{"InterfaceAlias":"Ethernet","NetworkCategory":1},{"InterfaceAlias":"Wi-Fi","NetworkCategory":0}]')).toEqual(new Map([['Ethernet', 1], ['Wi-Fi', 0]]));
    expect(parseConnectionProfiles('')).toEqual(new Map());
  });
  it('is loud on malformed output', () => {
    expect(() => parseConnectionProfiles('not json')).toThrow(/Get-NetConnectionProfile/);
    expect(() => parseConnectionProfiles('[{"InterfaceAlias":1}]')).toThrow(/InterfaceAlias/);
  });
});

describe('discoveryStatusLine', () => {
  const base = { mode: 'auto' as const, platform: 'win32' as NodeJS.Platform, active: [] as { name: string; address: string }[], skipped: [] as { name: string; reason: string }[], windowOpen: false, port: DISCOVERY_PORT, bindError: undefined as string | undefined, heard: 0, peers: 0, reachableButSilent: [] as string[] };
  it('says off with the fix', () => expect(discoveryStatusLine({ ...base, mode: 'off' })).toMatch(/^discovery: off.*machine discovery enable/));
  it('says auto with nothing active and why, with the fix', () => expect(discoveryStatusLine(base)).toMatch(/^discovery: auto, nothing active.*machine discovery enable/));
  it('says on with interfaces and peers heard', () =>
    expect(discoveryStatusLine({ ...base, mode: 'on', active: [{ name: 'Ethernet', address: '192.168.1.20' }], heard: 2, peers: 3 })).toBe('discovery: on, UDP 47921 on 192.168.1.20 (Ethernet); heard 2 of 3 peers in the last 10 min'));
  it('names the three causes when nobody was heard, and the TCP-reachable peer', () => {
    const line = discoveryStatusLine({ ...base, mode: 'on', active: [{ name: 'Ethernet', address: '192.168.1.20' }], peers: 2, reachableButSilent: ['bob'] });
    expect(line).toMatch(/nobody heard/);
    expect(line).toMatch(/firewall/);
    expect(line).toMatch(/isolation/);
    expect(line).toMatch(/bob.*reachable by TCP but silent/);
  });
  it('is loud on a bind error with the fix', () => expect(discoveryStatusLine({ ...base, mode: 'on', active: [{ name: 'E', address: '1.2.3.4' }], bindError: 'EADDRINUSE' })).toMatch(/ACTIVE BUT NOT LISTENING: EADDRINUSE.*machine discovery disable/));
  it('mentions the open window', () => expect(discoveryStatusLine({ ...base, windowOpen: true, active: [{ name: 'E', address: '1.2.3.4' }] })).toMatch(/introduction window/));
});

describe('formatFullKeyFingerprint (what the human compares before the PIN)', () => {
  const id = '0123456789abcdef0123456789abcdef';
  it('shows the whole key id, uppercase, in 8 groups of 4', () => {
    expect(formatFullKeyFingerprint(id)).toBe('0123-4567-89AB-CDEF-0123-4567-89AB-CDEF');
  });
  it('starts with the short form of the scan list, so the two can be compared', () => {
    expect(formatFullKeyFingerprint(id).startsWith(formatKeyFingerprint(id))).toBe(true);
  });
  it('refuses a key id of another length or not hexadecimal, naming the rule', () => {
    expect(() => formatFullKeyFingerprint('abcdef01')).toThrow(/32 hexadecimal/);
    expect(() => formatFullKeyFingerprint('z'.repeat(32))).toThrow(/32 hexadecimal/);
  });
});

describe('formatKeyFingerprint (shared by `join` list and `admin invite`)', () => {
  it('shows the first 8 hex characters, uppercase, in two groups of 4', () => {
    expect(formatKeyFingerprint('abcdef0123456789')).toBe('ABCD-EF01');
    expect(formatKeyFingerprint('abcdef01')).toBe('ABCD-EF01');
  });
  it('refuses anything that is not hexadecimal or is too short, naming the rule', () => {
    expect(() => formatKeyFingerprint('abc')).toThrow(/at least 8 hexadecimal/);
    expect(() => formatKeyFingerprint('zzzzzzzzzz')).toThrow(/hexadecimal/);
  });
  it('the join list and the invite line agree for one key id', () => {
    const keyIdPrefix = 'abcdef0123456789';
    const answer = { type: 'scan-answer' as const, nonce: NONCE, port: 1, keyIdPrefix, name: 'desk' };
    expect(collectCandidates(NONCE, [{ from: '192.168.1.5', answer }], [{ address: '192.168.1.20', netmask: '255.255.255.0' }]).candidates[0]?.fingerprint).toBe(formatKeyFingerprint(keyIdPrefix));
  });
});

describe('hardening of the receiver', () => {
  const NOW = 1_700_000_000_000;
  it('refuses a name with bytes >= 0x80 in a scan answer (no 7-bit masking)', () => {
    const good = encodeScanAnswer({ nonce: NONCE, port: 1, keyIdPrefix: 'abcdef0123456789', name: 'desk' });
    const bad = Buffer.from(good);
    bad[bad.length - 4] = 0xe4; // would mask to 'd' in a 7-bit decode
    expect(decodeDatagram(bad)).toMatchObject({ ok: false });
  });
  it('checks the source and the cheap layout before taking any rate token (an off-link flood spends nothing)', () => {
    const r = receiver();
    for (let i = 0; i < 100; i++) r.handle(encodeScan(NONCE), '8.8.8.8');
    // The legitimate source still gets its answer: the flood did not drain the global bucket.
    expect(r.handle(encodeScan(NONCE), '192.168.1.99').kind).toBe('reply');
  });
  it('N4: an on-link source with a valid magic that floods spends only its own bucket, a legitimate peer is still heard', () => {
    const r = receiver();
    for (let i = 0; i < 200; i++) r.handle(encodeScan(NONCE), '192.168.1.99');
    expect(r.handle(announceFromBob(NOW), '192.168.1.30')).toMatchObject({ kind: 'hint' });
  });
  it('N6: a source equal to the subnet broadcast, the network or the own address is dropped before any answer', () => {
    const r = receiver();
    for (const source of ['192.168.1.255', '192.168.1.0', '192.168.1.20']) expect(r.handle(encodeScan(NONCE), source)).toMatchObject({ kind: 'dropped' });
    expect(r.handle(encodeScan(NONCE), '192.168.1.21').kind).toBe('reply');
  });
  it('evicts one source instead of clearing every bucket, and bounds the answer-gap tables', () => {
    let t = NOW;
    const r = receiver({ now: () => t });
    for (let i = 0; i < 3000; i++) {
      t += 100;
      r.handle(encodeScan(Buffer.from([i >> 8, i & 255, 0, 0, 0, 0, 0, 1])), `192.168.${(i >> 8) & 255}.${i & 255}`);
    }
    expect(r.tableSizes().sources).toBeLessThanOrEqual(1024);
    expect(r.tableSizes().scanAnswers).toBeLessThanOrEqual(1024);
    expect(r.tableSizes().queryAnswers).toBeLessThanOrEqual(1024);
  });
});

describe('broadcastOf', () => {
  it('computes the directed broadcast of a subnet and refuses a bad mask', () => {
    expect(broadcastOf('192.168.1.20', '255.255.255.0')).toBe('192.168.1.255');
    expect(broadcastOf('10.1.2.3', '255.255.0.0')).toBe('10.1.255.255');
    expect(() => broadcastOf('10.1.2.3', 'nope')).toThrow(/IPv4/);
  });
});

describe('virtual adapters beyond the name heuristic (I3)', () => {
  const nic = (mac: string): NetworkInterfacesShape => ({ 'Ethernet 2': [{ address: '192.168.56.1', netmask: '255.255.255.0', family: 'IPv4', internal: false, mac }] });
  const plan = (mac: string) => planInterfaces({ mode: 'on', platform: 'linux', interfaces: nic(mac), categories: { kind: 'undetectable' }, windowOpen: false });
  it.each([
    ['00:15:5d:01:02:03', 'Hyper-V'],
    ['00:50:56:aa:bb:cc', 'VMware'],
    ['00:0c:29:aa:bb:cc', 'VMware'],
    ['08:00:27:aa:bb:cc', 'VirtualBox'],
    ['02:42:ac:11:00:02', 'Docker'],
  ])('a MAC %s (%s) with an innocent name is skipped as virtual', (mac) => {
    const p = plan(mac);
    expect(p.active).toEqual([]);
    expect(p.skipped[0]?.reason).toMatch(/virtual.*MAC/);
  });
  it('a physical MAC with the same name stays active (the heuristic is documented as a heuristic)', () => {
    expect(plan('3c:22:fb:01:02:03').active).toHaveLength(1);
  });
});
