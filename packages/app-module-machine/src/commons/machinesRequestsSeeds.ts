import { machinesSeed } from './machinesSeeds.js';
import type { PeerEntry } from './machinesState.js';
import type { HeldSeed, PendingSeed, RequestsMachineSeed, RequestsState, SeedField } from './machinesRequestsState.js';

// The initial states of the Requests scenarios: this machine (midgard2, the admin machine) and its two peers, each holding requests that machines asked it to run. Made-up
// data only (the uuids and names of the Machines seeds). BROWSER-SAFE.

const MIDGARD2 = '11111111-1111-4111-8111-111111111111';
const THINKCENTRE = '22222222-2222-4222-8222-222222222222';
const MAC_M2 = '33333333-3333-4333-8333-333333333333';

const held = (id: string, peer: 'midgard2' | 'thinkcentre' | 'mac-m2', command: string, ttlSeconds: number, askedSecondsAgo: number): HeldSeed => ({
  id,
  peerUuid: peer === 'midgard2' ? MIDGARD2 : peer === 'thinkcentre' ? THINKCENTRE : MAC_M2,
  peerName: peer,
  shell: 'sh',
  command,
  ttlSeconds,
  askedSecondsAgo,
});
// A request whose caller declared a payload on stdin (json, 64 KiB: broad): the Allow signs an entry that accepts it, and every surface says so (user feedback 2026-12-06).
const heldWithStdin = (id: string, peer: 'midgard2' | 'thinkcentre' | 'mac-m2', command: string, ttlSeconds: number, askedSecondsAgo: number): HeldSeed => ({
  ...held(id, peer, command, ttlSeconds, askedSecondsAgo),
  inputDecl: { format: 'json', maxBytes: 65536, chars: ['letters', 'digits', 'space', 'json'] },
});
const pending = (peer: 'midgard2' | 'thinkcentre' | 'mac-m2', command: string, count: number, lastSeenAgoSeconds?: number): PendingSeed => ({
  peerUuid: peer === 'midgard2' ? MIDGARD2 : peer === 'thinkcentre' ? THINKCENTRE : MAC_M2,
  peerName: peer,
  shell: 'sh',
  command,
  count,
  ...(lastSeenAgoSeconds !== undefined ? { lastSeenAgoSeconds } : {}),
});

export const REQUESTS_SEED_NAMES = ['requests-two-peers', 'requests-peer-unreachable', 'requests-allow-offline', 'requests-allow-offline-restarted', 'requests-allow-stale-base', 'requests-allow-install-refused', 'requests-allow-asleep', 'requests-read-none', 'requests-read-unreachable', 'requests-read-unreachable-nocopy', 'requests-read-old-build', 'requests-read-stale', 'requests-peer-too-old', 'requests-truncated', 'requests-deny-refused', 'requests-only-refused', 'requests-only-waiting', 'requests-many-rows', 'requests-refused-hide', 'requests-network-mixed', 'requests-network-online', 'requests-bad-placeholder', 'requests-expiring', 'requests-actor-commands'] as const;
export type RequestsSeedName = (typeof REQUESTS_SEED_NAMES)[number];

const PC_WFOLLONIER = '44444444-4444-4444-8444-444444444444';
const PI_LAB = '55555555-5555-4555-8555-555555555555';

export const ALLOWED_SEED_NAMES = ['allowed-read-fresh', 'allowed-read-unreachable', 'allowed-read-old-build'] as const;
export type AllowedSeedName = (typeof ALLOWED_SEED_NAMES)[number];

/** The Allowed page scenarios (MACH-174 D3): thinkcentre lists the copy held here (version 4, the policy it holds); only the read of it differs. */
export function allowedSeed(name: AllowedSeedName, startedAtMs: number): RequestsState {
  const state = requestsSeed('requests-two-peers', startedAtMs);
  const think = state.byMachine[THINKCENTRE] as RequestsMachineSeed;
  think.policyRead = { mode: name === 'allowed-read-fresh' ? 'fresh' : name === 'allowed-read-unreachable' ? 'unreachable' : 'old-build', copy: 'current' };
  return state;
}

/** What the probe of the daemon says of a peer in a scenario of the network states: `seenAgoSeconds` is the check (direct) or the last direct contact (not direct); absent: never seen. */
function probe(peer: PeerEntry, nowSeconds: number, state: 'direct' | 'not-direct', seenAgoSeconds?: number): PeerEntry {
  const text = state === 'direct' ? `direct now (12 ms, checked ${seenAgoSeconds ?? 0} s ago)` : seenAgoSeconds === undefined ? 'not reachable directly (never seen directly; relay inbox only)' : `not reachable directly (last seen ${Math.round(seenAgoSeconds / 3600)} h ago; relay inbox only)`;
  const { reachableSeenAt: _old, ...rest } = peer;
  return { ...rest, reachableState: state, reachable: text, ...(seenAgoSeconds !== undefined ? { reachableSeenAt: nowSeconds - seenAgoSeconds } : {}) };
}

/** A peer made from another one (a made-up registration: the scenarios check no signature). */
const clonePeer = (from: PeerEntry, uuid: string, name: string): PeerEntry => ({ ...from, registration: { ...from.registration, body: { ...from.registration.body, uuid, name } } });

const base = (): Record<string, RequestsMachineSeed> => ({
  // The second held row is a read-only command with a generic form (`systemctl status <unit:name(dot)>`): the card proposes it (check:layout shoots it).
  [MIDGARD2]: { mode: 'answers', held: [held('req-self-01', 'thinkcentre', 'uname -a', 540, 20), held('req-self-02', 'mac-m2', 'systemctl status nginx', 600, 15), heldWithStdin('req-self-03', 'thinkcentre', 'queue push remote.probe2 --stdin --cli-foreground', 900, 25)], pending: [pending('thinkcentre', 'df -h', 2)] },
  [THINKCENTRE]: {
    mode: 'answers',
    held: [held('req-think-01', 'midgard2', 'systemctl status nginx', 1500, 90), held('req-think-02', 'mac-m2', 'journalctl -n 50', 300, 200)],
    pending: [pending('mac-m2', 'free -m', 3)],
  },
  [MAC_M2]: { mode: 'answers', held: [held('req-mac-01', 'midgard2', 'queue --version', 1560, 40)], pending: [] },
});

// MACH-329: a command line, an actor name and an optional stdin payload: structured JSON (with its closed field list), free text, open JSON or none.
const actorHeld = (id: string, actor: string, command: string, askedSecondsAgo: number, stdin?: object | string, fields?: SeedField[]): HeldSeed => {
  const base = held(id, 'thinkcentre', command, 1800, askedSecondsAgo);
  if (stdin === undefined) {
    return { ...base, actorSample: { actor } };
  }
  const text = typeof stdin === 'string';
  const inputDecl = { format: text ? ('text' as const) : ('json' as const), maxBytes: 4 * 1024, chars: ['letters', 'digits', 'space', 'punct', ...(text ? [] : ['json'])], ...(fields === undefined ? {} : { fields }) };
  return { ...base, inputDecl, actorSample: { actor, payload: text ? stdin : JSON.stringify(stdin) } };
};
// @formatter:off
const name = { kind: 'name' };
const uuid = { kind: 'uuid' };
const duration = { kind: 'duration' };
const title = { kind: 'text', max: 120 };
const priority = { kind: 'enum', values: ['low', 'normal', 'high'] };
const status = { kind: 'enum', values: ['todo', 'doing', 'done'] };
const taskFields: SeedField[] = [{ key: 'title', type: title }, { key: 'priority', type: priority }, { key: 'project', type: name }];
const updateFields: SeedField[] = [
  { key: 'key', type: name },
  { key: 'title', type: title, optional: true },
  { key: 'status', type: status, optional: true },
  { key: 'priority', type: priority, optional: true },
  { key: 'project', type: name, optional: true },
  { key: 'assignee', type: uuid, optional: true },
  { key: 'reviewer', type: uuid, optional: true },
  { key: 'estimate', type: duration, optional: true },
  { key: 'spent', type: duration, optional: true },
  { key: 'branch', type: name, optional: true },
  { key: 'commit', type: { kind: 'hexid' }, optional: true },
  { key: 'milestone', type: name, optional: true },
  { key: 'severity', type: { kind: 'enum', values: ['minor', 'major', 'critical'] }, optional: true },
  { key: 'order', type: { kind: 'int', min: 0, max: 999 }, optional: true },
  { key: 'note', type: title, optional: true },
];
const actorCommands = (): HeldSeed[] => [
  actorHeld('req-actor-01', 'task', 'task create', 20, { title: 'Fix the login page', priority: 'high', project: 'website' }, taskFields),
  actorHeld('req-actor-02', 'task', 'task status', 22, { key: 'MACH-329', status: 'doing', assignee: '11111111-1111-4111-8111-111111111111' }, [{ key: 'key', type: name }, { key: 'status', type: status }, { key: 'assignee', type: uuid, optional: true }]),
  actorHeld('req-actor-03', 'task', 'task import', 25, { tasks: [{ title: 'Migrate the settings page', priority: 'normal', project: 'website' }, { title: 'Remove the old router', priority: 'low', project: 'website' }, { title: 'Update the install guide', priority: 'normal', project: 'docs' }] }, [{ key: 'tasks', type: { kind: 'list', max: 50, fields: taskFields } }]),
  actorHeld('req-actor-04', 'task', 'task comment 42', 30, 'Reproduced on the second machine.\nThe fix is ready for review.'),
  actorHeld('req-actor-05', 'flow', 'flow report', 35, { run: '9f2c41ab', step: 'build', result: 'passed', duration: '252s' }, [{ key: 'run', type: { kind: 'hexid' } }, { key: 'step', type: name }, { key: 'result', type: { kind: 'enum', values: ['passed', 'failed', 'skipped'] } }, { key: 'duration', type: duration }]),
  actorHeld('req-actor-06', 'flow', 'flow status', 40),
  actorHeld('req-actor-07', 'flow', 'flow event r81', 45, { event: 'artifact-published', commit: 'a1b2c3d', artifacts: ['cli.tgz', 'daemon.tgz'] }),
  actorHeld('req-actor-08', 'queue', 'queue push', 50, { queue: 'builds', priority: 2, delay: '30s' }, [{ key: 'queue', type: name }, { key: 'priority', type: { kind: 'int', min: 0, max: 9 } }, { key: 'delay', type: duration, optional: true }]),
  actorHeld('req-actor-09', 'queue', 'queue listen', 55, { queue: 'deploy-events', port: 8787 }, [{ key: 'queue', type: name }, { key: 'port', type: { kind: 'port' } }]),
  actorHeld('req-actor-10', 'task', 'task update', 60, { key: 'MACH-329', title: 'Cap the field list', status: 'doing', priority: 'high', estimate: '2h', branch: 'main', severity: 'minor', order: 3 }, updateFields),
  actorHeld('req-actor-11', 'queue', 'queue import', 65, 'queue,priority,delay\nbuilds,2,30s\ndeploys,5,0s'),
];
// @formatter:on

/** A fresh state: nothing is shared between two scenarios. `startedAtMs` is the moment the scenario is created. */
export function requestsSeed(name: RequestsSeedName, startedAtMs: number): RequestsState {
  const byMachine = base();
  const mac = byMachine[MAC_M2] as RequestsMachineSeed;
  let denyRefused = false;
  switch (name) {
    case 'requests-two-peers':
      break;
    case 'requests-peer-unreachable':
      mac.mode = 'unreachable';
      break;
    case 'requests-allow-offline':
      // thinkcentre lists its requests, but is offline when the Allow is delivered: the first two retries still find it offline, the third delivers.
      (byMachine[THINKCENTRE] as RequestsMachineSeed).allowOffline = { retries: ['still-offline', 'still-offline', 'delivered'] };
      break;
    case 'requests-allow-offline-restarted':
      // Same, but the daemon restarted after the Allow: it holds nothing to send again.
      (byMachine[THINKCENTRE] as RequestsMachineSeed).allowOffline = { retries: 'nothing-retained' };
      break;
    case 'requests-allow-stale-base':
      // The read is fine (version 4), then the target refuses the delivery: it moved to version 7 meanwhile (another admin machine signed).
      (byMachine[THINKCENTRE] as RequestsMachineSeed).allowFailure = 'stale-base';
      break;
    case 'requests-allow-install-refused':
      (byMachine[THINKCENTRE] as RequestsMachineSeed).allowFailure = 'install-refused';
      break;
    case 'requests-allow-asleep':
      // The target is suspended: a wake packet got no answer. The first retry finds it still asleep, the second delivers.
      (byMachine[THINKCENTRE] as RequestsMachineSeed).allowOffline = { retries: ['still-offline', 'delivered'], asleep: true };
      break;
    case 'requests-peer-too-old':
      mac.mode = 'too-old';
      break;
    // MACH-174: the policy of thinkcentre is READ before an Allow is signed. It lists its requests in every one of these; only the read differs.
    case 'requests-read-none':
      (byMachine[THINKCENTRE] as RequestsMachineSeed).policyRead = { mode: 'none' };
      break;
    case 'requests-read-unreachable':
      (byMachine[THINKCENTRE] as RequestsMachineSeed).policyRead = { mode: 'unreachable', copy: 'held' };
      break;
    case 'requests-read-unreachable-nocopy':
      (byMachine[THINKCENTRE] as RequestsMachineSeed).policyRead = { mode: 'unreachable' };
      break;
    case 'requests-read-old-build':
      (byMachine[THINKCENTRE] as RequestsMachineSeed).policyRead = { mode: 'old-build', copy: 'held' };
      break;
    case 'requests-read-stale':
      (byMachine[THINKCENTRE] as RequestsMachineSeed).policyRead = { mode: 'stale' };
      break;
    case 'requests-truncated':
      // The peer answers the 100 newest groups of 130 and says so.
      mac.pending = Array.from({ length: 100 }, (_, i) => pending(i % 2 === 0 ? 'thinkcentre' : 'midgard2', `ls /srv/job-${100 - i}`, 1 + (i % 4)));
      mac.pendingTotal = 130;
      break;
    case 'requests-deny-refused':
      denyRefused = true;
      break;
    case 'requests-only-refused': {
      // Nothing waits: the table has Refused earlier rows only, at different times (the sort has something to order).
      const own = byMachine[MIDGARD2] as RequestsMachineSeed;
      own.held = [];
      own.pending = [pending('thinkcentre', 'df -h', 2, 90), pending('mac-m2', 'systemctl restart nginx', 1, 600), pending('thinkcentre', 'journalctl -u sshd -n 100', 5, 5400), pending('mac-m2', 'free -m', 3, 86_400)];
      (byMachine[THINKCENTRE] as RequestsMachineSeed).held = [];
      (byMachine[THINKCENTRE] as RequestsMachineSeed).pending = [pending('mac-m2', 'free -m', 3, 1200), pending('midgard2', 'uptime', 1, 7200)];
      mac.held = [];
      break;
    }
    case 'requests-only-waiting': {
      // Callers wait, nothing was refused earlier.
      (byMachine[MIDGARD2] as RequestsMachineSeed).pending = [];
      (byMachine[THINKCENTRE] as RequestsMachineSeed).pending = [];
      break;
    }
    case 'requests-many-rows': {
      // 60 refused rows on this machine (newest first by the seed order, from 1 minute to 5 days) and held requests everywhere.
      const own = byMachine[MIDGARD2] as RequestsMachineSeed;
      own.pending = Array.from({ length: 60 }, (_, i) => pending(i % 3 === 0 ? 'mac-m2' : 'thinkcentre', `ls /srv/job-${60 - i}`, 1 + (i % 5), 60 + i * 2000));
      break;
    }
    case 'requests-refused-hide': {
      // A few refused rows on every machine: Deny hides one (nothing is sent), Show hidden brings them back.
      (byMachine[MIDGARD2] as RequestsMachineSeed).held = [];
      (byMachine[MIDGARD2] as RequestsMachineSeed).pending = [pending('thinkcentre', 'df -h', 2, 120), pending('mac-m2', 'free -m', 1, 900), pending('thinkcentre', 'uptime', 4, 4000)];
      (byMachine[THINKCENTRE] as RequestsMachineSeed).held = [];
      (byMachine[THINKCENTRE] as RequestsMachineSeed).pending = [pending('mac-m2', 'who', 1, 300), pending('midgard2', 'last -n 5', 2, 3600)];
      mac.held = [];
      mac.pending = [pending('thinkcentre', 'ps aux', 6, 1500)];
      break;
    }
    case 'requests-network-mixed':
    case 'requests-network-online':
      break;
    case 'requests-bad-placeholder':
      // A command whose second word is an angle bracket that is not a complete placeholder (<label:type>): the policy cannot hold it, the Allow derivation refuses it (decision 125).
      mac.held = [held('req-mac-bad', 'midgard2', 'git <name>', 1560, 40)];
      break;
    case 'requests-actor-commands':
      // Only the sample commands wait on this machine: the peers hold nothing.
      for (const m of Object.values(byMachine)) {
        m.held = [];
        m.pending = [];
      }
      (byMachine[MIDGARD2] as RequestsMachineSeed).held = actorCommands();
      break;
    case 'requests-expiring': {
      // One request ends 25 s after the scenario starts: the page counts it down to "expired" (the mock lists nothing whose time ran out, so the state is the page's own countdown), next to one that waits long.
      const own = byMachine[MIDGARD2] as RequestsMachineSeed;
      own.held = [held('req-self-ends', 'thinkcentre', 'uname -a', 25, 500), held('req-self-waits', 'mac-m2', 'systemctl status nginx', 1500, 30)];
      own.pending = [];
      break;
    }
  }
  const machines = machinesSeed('two-trusted-peers');
  const nowSeconds = Math.floor(startedAtMs / 1000);
  const [think, macPeer] = machines.peers as [PeerEntry, PeerEntry];
  if (name === 'requests-network-online') {
    // Every machine answers and is reachable directly: the quiet case.
    machines.peers = [probe(think, nowSeconds, 'direct', 8), probe(macPeer, nowSeconds, 'direct', 8)];
  }
  if (name === 'requests-network-mixed') {
    // The user's real setup, grown to the four causes: thinkcentre online; mac-m2 and pc-wfollonier offline (not reachable directly: one seen 5 h ago, one never) and their reads fail; pi-lab is reachable but too old to list its requests.
    mac.mode = 'unreachable';
    byMachine[PC_WFOLLONIER] = { mode: 'unreachable', held: [], pending: [] };
    byMachine[PI_LAB] = { mode: 'too-old', held: [], pending: [] };
    machines.peers = [
      probe(think, nowSeconds, 'direct', 8),
      probe(macPeer, nowSeconds, 'not-direct', 5 * 3600),
      probe(clonePeer(macPeer, PC_WFOLLONIER, 'pc-wfollonier'), nowSeconds, 'not-direct'),
      probe(clonePeer(think, PI_LAB, 'pi-lab'), nowSeconds, 'direct', 8),
    ];
  }
  return { machines, startedAtMs, byMachine, denyRefused, gone: [] };
}
