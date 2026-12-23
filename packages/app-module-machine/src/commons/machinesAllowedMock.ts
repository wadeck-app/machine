import { requestsRoutes } from './machinesRequestsMock.js';
import { copyOf, type RequestsState, type SignedPolicyWire } from './machinesRequestsState.js';
import { MODULE_PREFIX, type MockRoutes } from './mockRoutes.js';

// The Allowed page on mock data (MACH-174 D3): the policy each peer holds as the copy kept here, with the routes of the Requests scenarios (context, policy-read, allow, admin key) so that a
// Delete or a change of lifetime goes through the real page code up to the read. BROWSER-SAFE: no import of another package, no Node API.

interface Row {
  key: string;
  listLabel: string;
  listTitle: string;
  peerName: string;
  index: number;
  shell: string;
  text: string;
  typed: boolean;
  lifetimeText: string;
  limited: boolean;
  limitNote: string;
  peerUuid: string;
  maxCalls: number | null;
  expiresAt: number | null;
  lastUsedAt: number | null;
  lastUsedSort: number;
  lastUsedText: string;
  lastUsedNote: string;
  removeCommand: string;
}

const rowsOf = (policy: SignedPolicyWire): Row[] =>
  (policy.body.defaults as Array<{ shell: string; command: string }>).map((e, i) => ({
    key: `default|${e.shell}|${e.command}`,
    listLabel: 'default',
    listTitle: 'Default list (every trusted peer without a list of its own)',
    peerName: '',
    index: i + 1,
    shell: e.shell,
    text: e.command,
    typed: false,
    lifetimeText: 'permanent',
    limited: false,
    limitNote: '',
    peerUuid: '',
    maxCalls: null,
    expiresAt: null,
    lastUsedAt: null,
    lastUsedSort: -1,
    lastUsedText: 'never',
    lastUsedNote: 'No accepted use.',
    removeCommand: '',
  }));

/** `GET /allowed`: this machine (nothing allowed) and each peer with the copy held here (a scenario with `policyRead.copy`), the others with an empty list. */
export function allowedPage(state: RequestsState): unknown {
  const self = state.machines.admin;
  const peers = state.machines.peers.map((p) => p.registration.body);
  const peerMachine = (p: { uuid: string; name: string }) => {
    const copy = copyOf(state, p.uuid);
    return {
      uuid: p.uuid, name: p.name, isSelf: false, source: 'signed-here', sourceText: 'the last one signed here', mode: 'admin', version: copy?.body.version ?? null, signedText: 'signed 1 h ago', signedIso: '',
      entries: copy === null ? [] : rowsOf(copy), deliveryNote: '', problem: '', emptyText: 'No policy signed here yet.', fillCommand: `machine admin allow ${p.name} -- <command>`, canEdit: true, editNote: '',
    };
  };
  const machines = [
    { uuid: self.uuid, name: self.name, isSelf: true, source: 'installed', sourceText: 'in force on this machine', mode: 'admin', version: null, signedText: '', signedIso: '', entries: [], deliveryNote: '', problem: '', emptyText: 'Nothing is allowed on this machine yet.', fillCommand: `machine admin allow ${self.name} -- <command>`, canEdit: true, editNote: '' },
    ...peers.map(peerMachine),
  ];
  return { machine: { uuid: self.uuid, name: self.name }, entryCount: machines.reduce((n, m) => n + m.entries.length, 0), machineCount: machines.length, machines, warnings: [] };
}

/** The routes of an Allowed scenario: those of the Requests scenarios plus the list of the Allowed page. */
export function allowedRoutes(state: RequestsState, clock: () => number = Date.now): MockRoutes {
  return { ...requestsRoutes(state, clock), [`GET ${MODULE_PREFIX}/allowed`]: () => ({ status: 200, body: allowedPage(state), delayMs: 120 }) };
}
