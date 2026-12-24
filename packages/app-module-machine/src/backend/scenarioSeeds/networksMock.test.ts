import { describe, expect, it } from 'vitest';
import { NETWORKS_SEED_NAMES, networksRoutes, type NetworksSeedName } from '../../commons/networksMock.js';
import { SCENARIOS } from '../../commons/scenarioList.js';
import type { ErrorBody, NetworksAnswer, SwitchNetworkAnswer } from '../../commons/routeContracts.js';
import { expectNoRealData } from './privacyScan.testUtil.js';

// The scenarios of the Networks page (MACH-197): two networks (one active), only `default`, a network with no pin, a damaged file and a daemon that is down.

const GET = 'GET /api/modules/machine/networks';
const SWITCH = 'POST /api/modules/machine/networks/switch';
const T0 = 1_800_000_000;

const routes = (name: NetworksSeedName, clock: () => number = () => T0) => {
  const r = networksRoutes(name, clock);
  const call = (route: string, body?: unknown) => (r[route] as (req: { params: Record<string, string>; body: unknown }) => { status?: number; body?: unknown })({ params: {}, body });
  return {
    read: () => call(GET).body as NetworksAnswer,
    switchTo: (network: string, from: string) => call(SWITCH, { network, from }) as { status: number; body: SwitchNetworkAnswer | ErrorBody },
  };
};

describe('the scenarios are on the Networks page', () => {
  it('every seed name has a scenario offered on /networks', () => {
    for (const name of NETWORKS_SEED_NAMES) expect(SCENARIOS.find((s) => s.id === name)?.pages).toEqual(['/networks']);
  });
});

describe('networks-two', () => {
  it('has two named networks, one active, and default (no file)', () => {
    const a = routes('networks-two').read();
    expect(a.active).toBe('vissigen');
    expect(a.networks.map((n) => [n.name, n.active, n.exists])).toEqual([['default', false, false], ['home', false, true], ['vissigen', true, true]]);
    expect(a.networks.filter((n) => n.active)).toHaveLength(1);
  });

  it('has a machine pinned only in the inactive network, not reachable on the active one (shown as "not on this network")', () => {
    const a = routes('networks-two').read();
    const mid = a.reachability.peers.find((p) => p.name === 'midgard2');
    expect(mid?.state).toBe('not-direct');
    expect(a.networks.filter((n) => n.peers.some((p) => p.name === 'midgard2')).map((n) => n.name)).toEqual(['home']);
  });

  it('a Switch changes the active network of the next read; the first read still carries the old measure, the next the new one', () => {
    let t = T0;
    const r = routes('networks-two', () => t);
    const done = r.switchTo('home', 'vissigen');
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ ok: true, active: 'home', was: 'vissigen', changed: true, switchedAt: T0 });
    t = T0 + 1;
    const first = r.read();
    expect(first.active).toBe('home');
    expect(first.reachability.peers.every((p) => (p.checkedAt as number) < T0)).toBe(true);
    t = T0 + 4;
    const second = r.read();
    expect(second.reachability.peers.every((p) => (p.checkedAt as number) >= T0)).toBe(true);
    // nas is not reachable with the addresses of home: the measure says so.
    expect(second.reachability.peers.find((p) => p.name === 'nas')?.state).toBe('not-direct');
  });

  it('refuses a stale page (409) and an unknown network (404), as the backend does', () => {
    const r = routes('networks-two');
    expect(r.switchTo('home', 'default').status).toBe(409);
    expect(r.switchTo('work', 'vissigen').status).toBe(404);
  });
});

describe('the other scenarios', () => {
  it('networks-default-only lists only default, active, with one pinned peer', () => {
    const a = routes('networks-default-only').read();
    expect(a.networks.map((n) => n.name)).toEqual(['default']);
    expect(a.networks[0]?.peers).toHaveLength(1);
  });

  it('networks-no-pins has a network with a file and no pinned peer', () => {
    const lab = routes('networks-no-pins').read().networks.find((n) => n.name === 'lab');
    expect(lab).toMatchObject({ exists: true, peers: [] });
  });

  it('networks-damaged lists a network with its problem (refused on Switch), and says why reachability is missing', () => {
    const r = routes('networks-damaged');
    const a = r.read();
    expect(a.networks.find((n) => n.name === 'broken')?.problem).toMatch(/cannot be used/);
    expect(a.reachability).toMatchObject({ known: false, peers: [] });
    expect(a.reachability.note).toMatch(/daemon is not running/);
    expect(r.switchTo('broken', 'home').status).toBe(409);
  });

  it('carries no real data', () => {
    for (const name of NETWORKS_SEED_NAMES) expectNoRealData(JSON.stringify(routes(name).read()));
  });
});
