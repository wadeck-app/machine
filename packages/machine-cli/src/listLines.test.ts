import { describe, expect, it } from 'vitest';
import { listPeerLine, listSelfLine, notOnNetworkFix, unknownAddressFix } from './listLines.js';

// The words of `machine list`: one line per machine. Pure: no relay, no daemon, no file.

const NOW = 1_000_000;
const UUID = '3f2a9c1e-0000-4000-8000-000000000001';
const peer = { name: 'laptop', uuid: UUID, aliases: [] as string[] };

describe('listSelfLine', () => {
  it('this machine: its name, the mark and the policy mode', () => {
    expect(listSelfLine({ name: 'desktop', uuid: UUID, aliases: [] }, 'admin')).toBe('desktop (3f2a9c1e)  this machine, policy admin');
  });
  it('with aliases', () => {
    expect(listSelfLine({ name: 'desktop', uuid: UUID, aliases: ['main', 'pc'] }, 'local')).toBe('desktop (3f2a9c1e)  aliases: main, pc  this machine, policy local');
  });
});

describe('listPeerLine', () => {
  it('a known address and a relay that says online: no relay word', () => {
    expect(listPeerLine({ ...peer, relay: { source: 'relay', addresses: [{ host: '192.168.1.20', port: 47921 }], online: true } }, NOW)).toBe('laptop (3f2a9c1e)  192.168.1.20:47921  online');
  });

  it('offline with the last contact', () => {
    expect(listPeerLine({ ...peer, relay: { source: 'relay', addresses: [{ host: '192.168.1.20', port: 47921 }], online: false, lastSeen: NOW - 7200 } }, NOW)).toBe('laptop (3f2a9c1e)  192.168.1.20:47921  offline, last contact 2 h ago');
  });

  it('no relay at all: the remembered address is shown, nothing about a relay', () => {
    const line = listPeerLine({ ...peer, relay: { source: 'last-known', addresses: [{ host: '192.168.1.20', port: 47921 }], noRelay: true } }, NOW);
    expect(line).toBe('laptop (3f2a9c1e)  192.168.1.20:47921');
    expect(line).not.toMatch(/relay/i);
  });

  it('a relay that has no record of the peer but an address is remembered: the address and no complaint', () => {
    const line = listPeerLine({ ...peer, relay: { source: 'last-known', addresses: [{ host: '192.168.1.20', port: 47921 }], problem: 'no record published yet: the relay lists a machine only once its daemon has published its address' } }, NOW);
    expect(line).toBe('laptop (3f2a9c1e)  192.168.1.20:47921');
  });

  it('a pinned address wins over the others, more addresses are counted', () => {
    const line = listPeerLine({ ...peer, pinned: [{ host: '10.0.0.9', port: 1 }], relay: { source: 'relay', addresses: [{ host: '192.168.1.20', port: 47921 }, { host: '[::1]', port: 2 }], online: true } }, NOW);
    expect(line).toBe('laptop (3f2a9c1e)  10.0.0.9:1  online');
  });

  it('several published addresses: the first and how many more', () => {
    expect(listPeerLine({ ...peer, relay: { source: 'relay', addresses: [{ host: '192.168.1.20', port: 47921 }, { host: '10.0.0.2', port: 47921 }], online: true } }, NOW)).toBe('laptop (3f2a9c1e)  192.168.1.20:47921 (+1)  online');
  });

  it('IPv6 is bracketed', () => {
    expect(listPeerLine({ ...peer, relay: { source: 'relay', addresses: [{ host: 'fe80::1', port: 7 }], online: true } }, NOW)).toContain('[fe80::1]:7');
  });

  it('dialled presence when the relay says nothing: online', () => {
    expect(listPeerLine({ ...peer, relay: { source: 'last-known', addresses: [{ host: '192.168.1.20', port: 47921 }], noRelay: true }, presence: { online: true, by: 'dial', checkedAt: NOW - 8, ms: 12 } }, NOW)).toBe('laptop (3f2a9c1e)  192.168.1.20:47921  online');
  });

  it('dialled presence: offline, with the last direct contact', () => {
    expect(listPeerLine({ ...peer, relay: { source: 'last-known', addresses: [{ host: '192.168.1.20', port: 47921 }], noRelay: true }, presence: { online: false, by: 'dial', checkedAt: NOW - 2, lastSeenAt: NOW - 90_000, cause: 'connect ECONNREFUSED' } }, NOW)).toBe('laptop (3f2a9c1e)  192.168.1.20:47921  offline, last contact 25 h ago');
  });

  it('truly no address: "unknown address", nothing else on the line', () => {
    expect(listPeerLine({ ...peer }, NOW)).toBe('laptop (3f2a9c1e)  unknown address');
  });

  it('a record refused is not an address: unknown address, the cause goes to the log', () => {
    expect(listPeerLine({ ...peer, relay: { source: 'none', addresses: [], problem: 'address record refused: bad signature' } }, NOW)).toBe('laptop (3f2a9c1e)  unknown address');
  });

  it('aliases come after the name', () => {
    expect(listPeerLine({ ...peer, aliases: ['box', 'lap'], relay: { source: 'relay', addresses: [{ host: '192.168.1.20', port: 47921 }], online: true } }, NOW)).toBe('laptop (3f2a9c1e)  aliases: box, lap  192.168.1.20:47921  online');
  });
});

describe('unknownAddressFix', () => {
  it('nothing when every machine has an address', () => {
    expect(unknownAddressFix([])).toBeUndefined();
  });
  it('one Fix line naming the machines', () => {
    expect(unknownAddressFix(['laptop', 'box'])).toBe('Fix: no address for laptop, box: run `machine startup enable` on each (its daemon then shares its address), or `machine peer connect <machine> --address <host:port>`');
    expect(unknownAddressFix(['laptop'])).toBe('Fix: no address for laptop: run `machine startup enable` on it (its daemon then shares its address), or `machine peer connect laptop --address <host:port>`');
  });
});

describe('a machine pinned only in another network (MACH-197)', () => {
  it('says it is not on this network and where it is pinned, instead of unknown address and offline', () => {
    expect(listPeerLine({ ...peer, otherNetworks: ['home'], presence: { online: false, lastSeenAt: null } as never }, NOW)).toBe('laptop (3f2a9c1e)  not on this network (pinned in: home)');
  });

  it('lists every network that pins it', () => {
    expect(listPeerLine({ ...peer, otherNetworks: ['home', 'lab'] }, NOW)).toBe('laptop (3f2a9c1e)  not on this network (pinned in: home, lab)');
  });

  it('keeps showing an address that is known (a pinned one here, or the relay record): the machine is reachable on this network', () => {
    expect(listPeerLine({ ...peer, otherNetworks: ['home'], pinned: [{ host: '10.0.0.5', port: 7000 }] }, NOW)).toBe('laptop (3f2a9c1e)  10.0.0.5:7000');
    expect(listPeerLine({ ...peer, otherNetworks: ['home'], relay: { source: 'relay', addresses: [{ host: '192.168.1.20', port: 47921 }], online: true } }, NOW)).toBe('laptop (3f2a9c1e)  192.168.1.20:47921  online');
  });
});

describe('notOnNetworkFix', () => {
  it('nothing when no machine is concerned', () => {
    expect(notOnNetworkFix('vissigen', [])).toBeUndefined();
  });
  it('one machine pinned in one network: the exact two ways out', () => {
    expect(notOnNetworkFix('vissigen', [{ name: 'midgard2', networks: ['home'] }])).toBe(
      'Fix: midgard2 is not on the active network "vissigen": switch with `machine network use home`, or pin it here with `machine peer connect midgard2 --address <host:port>`',
    );
  });
  it('several machines: names the networks each is in and the command with a placeholder', () => {
    expect(notOnNetworkFix('vissigen', [{ name: 'a', networks: ['home'] }, { name: 'b', networks: ['lab', 'home'] }])).toBe(
      'Fix: a (pinned in: home), b (pinned in: lab, home) are not on the active network "vissigen": switch with `machine network use <name>`, or pin them here with `machine peer connect <machine> --address <host:port>`',
    );
  });
});
