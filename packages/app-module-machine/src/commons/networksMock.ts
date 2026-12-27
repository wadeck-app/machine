import { MODULE_PREFIX, type MockRoutes } from './mockRoutes.js';
import type { ErrorBody, NetworkReachabilityWire, NetworksAnswer, NetworkWire, SwitchNetworkAnswer, SwitchNetworkRequest } from './routeContracts.js';

// The scenarios of the Networks page (MACH-197): the two routes (`GET /networks`, `POST /networks/switch`) on made-up data, with the state in a closure so that a Switch changes
// what the next read answers, as the real backend does. After a switch the first read still carries the reachability measured with the OLD addresses (checked before the switch),
// the next ones the one measured with the new addresses: it shows the page waiting for the daemon. BROWSER-SAFE: no import of another package, no Node API.

const LAPTOP = { uuid: '22222222-2222-4222-8222-222222222222', name: 'laptop' };
const NAS = { uuid: '33333333-3333-4333-8333-333333333333', name: 'nas' };
// Pinned only in the network "home": with vissigen active it is elsewhere, not offline.
const MIDGARD = { uuid: '44444444-4444-4444-8444-444444444444', name: 'midgard2' };

const COMMANDS = { copy: 'machine network copy <from> <to>', pin: 'machine peer connect <machine> --network <name> --address <host:port>' };

export type NetworksSeedName = 'networks-two' | 'networks-default-only' | 'networks-no-pins' | 'networks-damaged';
export const NETWORKS_SEED_NAMES: readonly NetworksSeedName[] = ['networks-two', 'networks-default-only', 'networks-no-pins', 'networks-damaged'];

type Reach = Record<string, { state: 'direct' | 'not-direct'; text: string }>;

interface NetworksState {
  active: string;
  networks: NetworkWire[];
  /** What the daemon measures when `network` is the active one. */
  reach: Record<string, Reach>;
  /** The daemon is not answering: no reachability, one note. */
  daemonNote?: string;
  /** Reads left that still carry the old measure (after a switch). */
  stale: number;
  previous?: string;
}

const net = (name: string, active: boolean, peers: NetworkWire['peers'], over: Partial<NetworkWire> = {}): NetworkWire => ({
  name,
  file: name === 'default' ? 'connections.json' : `connections-${name}.json`,
  active,
  exists: true,
  peers,
  ...over,
});

const LAPTOP_DIRECT = { state: 'direct', text: 'direct (9 ms)' } as const;

function seed(name: NetworksSeedName): NetworksState {
  switch (name) {
    case 'networks-two':
      return {
        active: 'vissigen',
        networks: [
          net('default', false, [], { exists: false }),
          net('home', false, [{ ...LAPTOP, addresses: ['192.0.2.20:7000'] }, { ...MIDGARD, addresses: ['192.0.2.30:7000'] }]),
          net('vissigen', true, [{ ...LAPTOP, addresses: ['198.51.100.5:7000'] }, { ...NAS, addresses: ['198.51.100.9:7000'] }]),
        ],
        reach: {
          vissigen: { [LAPTOP.uuid]: LAPTOP_DIRECT, [NAS.uuid]: { state: 'direct', text: 'direct (31 ms)' }, [MIDGARD.uuid]: { state: 'not-direct', text: 'not direct: no handshake within 4000 ms' } },
          home: { [LAPTOP.uuid]: { state: 'direct', text: 'direct (2 ms)' }, [MIDGARD.uuid]: { state: 'direct', text: 'direct (5 ms)' }, [NAS.uuid]: { state: 'not-direct', text: 'not direct: no handshake within 4000 ms' } },
          default: { [LAPTOP.uuid]: { state: 'not-direct', text: 'not direct: no handshake within 4000 ms' }, [NAS.uuid]: { state: 'not-direct', text: 'not direct: no handshake within 4000 ms' }, [MIDGARD.uuid]: { state: 'not-direct', text: 'not direct: no handshake within 4000 ms' } },
        },
        stale: 0,
      };
    case 'networks-default-only':
      return {
        active: 'default',
        networks: [net('default', true, [{ ...LAPTOP, addresses: ['192.0.2.20:7000'] }])],
        reach: { default: { [LAPTOP.uuid]: LAPTOP_DIRECT, [NAS.uuid]: { state: 'not-direct', text: 'not direct: no record published yet' } } },
        stale: 0,
      };
    case 'networks-no-pins':
      return {
        active: 'default',
        networks: [net('default', true, [{ ...LAPTOP, addresses: ['192.0.2.20:7000'] }]), net('lab', false, [])],
        reach: {
          default: { [LAPTOP.uuid]: LAPTOP_DIRECT, [NAS.uuid]: { state: 'direct', text: 'direct (18 ms)' } },
          lab: { [LAPTOP.uuid]: { state: 'direct', text: 'direct (44 ms)' }, [NAS.uuid]: { state: 'direct', text: 'direct (19 ms)' } },
        },
        stale: 0,
      };
    case 'networks-damaged':
      return {
        active: 'home',
        networks: [
          net('default', false, [], { exists: false }),
          net('broken', false, [], { problem: '/home/me/.config/machine/connections-broken.json cannot be used (not valid JSON): it holds how this machine reaches each peer, nothing secret. Edit it to fix the field named, or delete it to go back to the addresses of the relay (its pins are then lost)' }),
          net('home', true, [{ ...LAPTOP, addresses: ['192.0.2.20:7000'] }]),
        ],
        reach: { home: {} },
        daemonNote: 'Reachability is not shown: the machine daemon is not running (no /home/me/.config/machine/daemon.port.json): press "Start the daemon" on the page, or run `machine daemon`',
        stale: 0,
      };
  }
}

const error = (status: number, kind: string, message: string): { status: number; body: ErrorBody } => ({ status, body: { status, kind, error: message, message } });

/** The routes of one scenario. Every call builds a new state (the closure of `create()`), so Reset starts again. */
export function networksRoutes(name: NetworksSeedName, clock: () => number = () => Math.floor(Date.now() / 1000)): MockRoutes {
  const state = seed(name);
  const key = (route: string): string => `${route.slice(0, route.indexOf(' '))} ${MODULE_PREFIX}${route.slice(route.indexOf(' ') + 1)}`;

  const read = (): NetworksAnswer => {
    const now = clock();
    const old = state.stale > 0 && state.previous !== undefined;
    if (state.stale > 0) {
      state.stale -= 1;
    }
    const measured = state.reach[old ? (state.previous as string) : state.active] ?? {};
    const people = [LAPTOP, NAS, MIDGARD].filter((p) => measured[p.uuid] !== undefined);
    const peers: NetworkReachabilityWire[] = people.map((p) => ({ ...p, ...(measured[p.uuid] as Reach[string]), checkedAt: old ? now - 25 : now - 1 }));
    return {
      active: state.active,
      networks: state.networks,
      reachability: state.daemonNote === undefined ? { known: true, peers } : { known: false, peers: [], note: state.daemonNote },
      commands: COMMANDS,
      now,
    };
  };

  return {
    [key('GET /networks')]: () => ({ status: 200, body: read(), delayMs: 120 }),
    [key('POST /networks/switch')]: (req) => {
      const body = req.body as Partial<SwitchNetworkRequest> | undefined;
      if (typeof body?.network !== 'string' || typeof body.from !== 'string') {
        return error(400, 'bad_request', 'the body must be { "network": "<name>", "from": "<the active network the page shows>" }: reload the page and try again');
      }
      if (!state.networks.some((n) => n.name === body.network)) {
        return error(404, 'unknown_network', `unknown network "${body.network}" (known: ${state.networks.map((n) => n.name).join(', ')}): pick one of them, or create it with \`machine peer connect <machine> --network ${body.network} --address <host:port>\``);
      }
      if (body.from !== state.active) {
        return error(409, 'active_changed', `the active network is now "${state.active}", not "${body.from}" (changed by another window or \`machine network use\` since this page was read): reload the page and choose again`);
      }
      const target = state.networks.find((n) => n.name === body.network) as NetworkWire;
      if (target.problem !== undefined) {
        return error(409, 'network_unusable', target.problem);
      }
      const answer: SwitchNetworkAnswer = { ok: true, active: target.name, was: state.active, changed: target.name !== state.active, switchedAt: clock() };
      if (answer.changed) {
        state.previous = state.active;
        state.active = target.name;
        state.networks = state.networks.map((n) => ({ ...n, active: n.name === target.name }));
        state.stale = 1;
      }
      return { status: 200, body: answer, delayMs: 400 };
    },
    // The tab counts of the manifest (the shell reads them whatever page is faked): a fake 0, never the real backend.
    [key('GET /requests')]: () => ({ status: 200, body: { count: 0 } }),
    [key('GET /candidacies')]: () => ({ status: 200, body: { count: 0 } }),
  };
}
