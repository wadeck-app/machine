import { describe, expect, it } from 'vitest';
import { checkedAfter, effectLines, notOnNetwork, emptyNetworkLines, resultSummary, type NetworksData } from './networksFlow.js';

const LAPTOP = { uuid: 'u-laptop', name: 'laptop' };
const NAS = { uuid: 'u-nas', name: 'nas' };

const data = (over: Partial<NetworksData> = {}): NetworksData => ({
  active: 'vissigen',
  networks: [
    { name: 'default', file: 'connections.json', active: false, exists: false, peers: [] },
    { name: 'home', file: 'connections-home.json', active: false, exists: true, peers: [{ ...LAPTOP, addresses: ['192.168.1.5:7000'] }] },
    { name: 'vissigen', file: 'connections-vissigen.json', active: true, exists: true, peers: [{ ...LAPTOP, addresses: ['10.8.0.5:7000'] }, { ...NAS, addresses: ['10.8.0.9:7000'] }] },
  ],
  reachability: { known: true, peers: [] },
  commands: { copy: 'machine network copy <from> <to>', pin: 'machine peer connect <machine> --network <name> --address <host:port>' },
  now: 1000,
  ...over,
});

describe('effectLines (what a click on Switch does, said before it)', () => {
  it('names the addresses used from then on, the peer pinned only in the current network, and that nothing is deleted', () => {
    const d = data();
    const lines = effectLines(d, d.networks[1]!);
    expect(lines[0]).toBe('From now on this machine connects to laptop at 192.168.1.5:7000 (the addresses pinned in "home" win over the address the relay gives).');
    expect(lines[1]).toBe('nas is pinned only in "vissigen" (10.8.0.9:7000): it is reached with the address the relay gives, until you pin it in "home". Its pin stays in "vissigen".');
    expect(lines[2]).toBe('Takes effect at the next connection, with no restart. Nothing is deleted or copied: switch back at any time.');
  });

  it('says every machine is reached with the address of the relay when the target pins nothing', () => {
    const d = data();
    const lines = effectLines(d, d.networks[0]!);
    expect(lines[0]).toBe('"default" pins no address: from now on every machine is reached with the address the relay gives.');
    expect(lines.some((l) => l.startsWith('laptop is pinned only in "vissigen"'))).toBe(true);
  });

  it('does not repeat a peer pinned in both networks', () => {
    const d = data();
    const lines = effectLines(d, d.networks[1]!);
    expect(lines.some((l) => l.startsWith('laptop is pinned only'))).toBe(false);
  });

  it('says a network whose file cannot be read stays to be fixed first, never what a switch would do', () => {
    const d = data();
    const bad = { ...d.networks[1]!, problem: 'x cannot be used (not valid JSON): fix it' };
    expect(effectLines(d, bad)).toEqual(['No Switch to "home" until its file is fixed or deleted (see above): the CLI refuses to run on a network file it cannot read.']);
  });
});

describe('emptyNetworkLines (a network with no pinned peer)', () => {
  it('says it pins nothing and gives the exact commands, with the name filled in', () => {
    const d = data();
    expect(emptyNetworkLines(d.networks[0]!, d.commands)).toEqual([
      'No peer is pinned in "default": its machines are reached with the address the relay gives.',
      'Pin one: `machine peer connect <machine> --network default --address <host:port>`',
    ]);
  });

});

describe('checkedAfter and resultSummary (what the switch did, said after it)', () => {
  it('a peer counts as checked with the new addresses only when the daemon checked it at or after the switch', () => {
    expect(checkedAfter({ uuid: 'a', name: 'a', state: 'direct', text: 't', checkedAt: 99 }, 100)).toBe(false);
    expect(checkedAfter({ uuid: 'a', name: 'a', state: 'direct', text: 't', checkedAt: 100 }, 100)).toBe(true);
    expect(checkedAfter({ uuid: 'a', name: 'a', state: 'direct', text: 't' }, 100)).toBe(false);
  });

  it('lists each machine with the address used and its state; a machine pinned only in the other network is not on this one', () => {
    const d = data({
      active: 'home',
      reachability: {
        known: true,
        peers: [
          { ...LAPTOP, state: 'direct', text: 'direct (8 ms)', checkedAt: 101 },
          { ...NAS, state: 'not-direct', text: 'not direct: timeout', checkedAt: 90 },
        ],
      },
    });
    const s = resultSummary(d, 100);
    expect(s.title).toBe('Active network: home');
    expect(s.rows).toEqual([
      { uuid: 'u-laptop', name: 'laptop', via: '192.168.1.5:7000', state: 'direct', text: 'direct (8 ms)', checked: true },
      { uuid: 'u-nas', name: 'nas', via: 'no address pinned in "home"', state: 'not-direct', text: 'not on this network (pinned in: vissigen)', checked: true },
    ]);
    expect(s.pending).toBe(false);
  });

  it('is not pending when every machine was checked after the switch', () => {
    const d = data({ active: 'home', reachability: { known: true, peers: [{ ...LAPTOP, state: 'direct', text: 'direct', checkedAt: 105 }] } });
    expect(resultSummary(d, 100).pending).toBe(false);
  });

  it('keeps the daemon note when it cannot say, and no rows', () => {
    const d = data({ reachability: { known: false, peers: [], note: 'Reachability is not shown: the machine daemon is not running' } });
    const s = resultSummary(d, 100);
    expect(s.rows).toEqual([]);
    expect(s.note).toBe('Reachability is not shown: the machine daemon is not running');
    expect(s.pending).toBe(false);
  });
});

describe('notOnNetwork (a machine pinned only in another network, MACH-197)', () => {
  const NAS_AWAY = { ...NAS, state: 'not-direct', text: 'not direct: timeout', checkedAt: 100 };

  it('lists a machine that is not pinned in the active network, is pinned in another one and is not reachable, with the exact fix', () => {
    const d = data({ reachability: { known: true, peers: [{ ...LAPTOP, state: 'direct', text: 'direct', checkedAt: 100 }, { ...NAS_AWAY, uuid: 'u-mid', name: 'midgard2' }] } });
    d.networks[1] = { ...d.networks[1]!, peers: [{ uuid: 'u-mid', name: 'midgard2', addresses: ['192.168.1.9:7000'] }] };
    expect(notOnNetwork(d)).toEqual([
      { uuid: 'u-mid', name: 'midgard2', pinnedIn: ['home'], text: 'not on this network (pinned in: home)', fix: 'Switch to "home", or pin it here with:', command: 'machine peer connect midgard2 --network vissigen --address <host:port>' },
    ]);
  });

  it('is empty for a machine pinned in the active network, for one pinned nowhere (reached through the relay) and for one that is reachable', () => {
    const d = data({ reachability: { known: true, peers: [{ ...LAPTOP, state: 'not-direct', text: 'x', checkedAt: 1 }, { uuid: 'u-x', name: 'x', state: 'not-direct', text: 'x', checkedAt: 1 }] } });
    expect(notOnNetwork(d)).toEqual([]);
    const reachable = data({ reachability: { known: true, peers: [{ uuid: 'u-mid', name: 'midgard2', state: 'direct', text: 'direct', checkedAt: 1 }] } });
    reachable.networks[1] = { ...reachable.networks[1]!, peers: [{ uuid: 'u-mid', name: 'midgard2', addresses: ['192.168.1.9:7000'] }] };
    expect(notOnNetwork(reachable)).toEqual([]);
  });

  it('is empty when the daemon cannot say which machines exist', () => {
    expect(notOnNetwork(data({ reachability: { known: false, peers: [], note: 'n' } }))).toEqual([]);
  });

  it('a result row of such a machine says it is not on this network instead of waiting for a check', () => {
    const d = data({ active: 'home', reachability: { known: true, peers: [{ ...NAS, state: 'not-direct', text: 'x', checkedAt: 200 }] } });
    d.networks[2] = { ...d.networks[2]!, active: false };
    d.networks[1] = { ...d.networks[1]!, active: true, peers: [{ ...LAPTOP, addresses: ['192.168.1.5:7000'] }] };
    const row = resultSummary(d, 100).rows[0]!;
    expect(row).toMatchObject({ name: 'nas', via: 'no address pinned in "home"', text: 'not on this network (pinned in: vissigen)', state: 'not-direct' });
  });
});
