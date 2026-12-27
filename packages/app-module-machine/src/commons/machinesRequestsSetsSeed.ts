import { emptySetsState, type SetEntrySeed, type SetSeed } from './machinesRequestsSets.js';
import { requestsSeed } from './machinesRequestsSeeds.js';
import type { RequestsState } from './machinesRequestsState.js';

// The scenarios of the sets of commands on the Requests page (allow-set-request.md, slice 3): the `requests-two-peers` state plus sets that callers asked for in ONE request. Made-up
// data only (the uuids and names of the Machines seeds). BROWSER-SAFE.

const MIDGARD2 = '11111111-1111-4111-8111-111111111111';
const THINKCENTRE = '22222222-2222-4222-8222-222222222222';
const MAC_M2 = '33333333-3333-4333-8333-333333333333';
const DAY = 86400;

export const REQUESTS_SETS_SEED_NAMES = ['requests-set-waiting', 'requests-set-partly-renew', 'requests-set-resolved', 'requests-set-error', 'requests-after-allow', 'requests-sets-unreadable', 'requests-set-aliases', 'requests-set-proposed-aliases', 'requests-local-peer', 'requests-local-mixed', 'requests-local-self', 'requests-set-expiring', 'requests-set-flow-13'] as const;
export type RequestsSetsSeedName = (typeof REQUESTS_SETS_SEED_NAMES)[number];

const JSON_STDIN = { format: 'json' as const, maxBytes: 65536, chars: ['letters', 'digits', 'space', 'json'] };

const taskEntries: SetEntrySeed[] = [
  { id: 'task-list', text: 'task list --json', for: '30d', why: 'list the tasks of the day' },
  { id: 'task-show', text: 'task show <taskId:hexid(8)> --json', for: '30d', why: 'read one task' },
  { id: 'task-done', text: 'task done <taskId:hexid(8)>', times: 10 },
  { id: 'queue-push', text: 'queue push remote.probe --stdin', times: 5, stdin: JSON_STDIN, why: 'hand a probe to the queue' },
  { id: 'flow-status', text: 'flow status', for: 'permanent' },
];

const taskSet = (id: string, over: Partial<SetSeed> = {}): SetSeed => ({ id, name: 'task remote', tool: 'task 2026.12.1', peerUuid: THINKCENTRE, peerName: 'thinkcentre', why: 'start of the agent session', ttlSeconds: 86_100, entries: taskEntries, ...over });

/** A fresh state: nothing is shared between two scenarios. `startedAtMs` is the moment the scenario is created. */
export function requestsSetsSeed(name: RequestsSetsSeedName, startedAtMs: number): RequestsState {
  const state = requestsSeed('requests-two-peers', startedAtMs);
  const own = state.byMachine[MIDGARD2];
  const think = state.byMachine[THINKCENTRE];
  if (own === undefined || think === undefined) {
    throw new Error('the requests-two-peers seed lost its machines');
  }
  state.setsState = emptySetsState();
  switch (name) {
    case 'requests-set-waiting':
      // One fresh set on this machine: every entry is new, so every box starts ticked; the last hint (permanent) is flagged as asked by the caller.
      own.sets = [taskSet('5e7a0001')];
      break;
    case 'requests-set-partly-renew':
      // A set on thinkcentre (listed after the unlock): one entry per status, so the card says which ones need a look and why.
      think.sets = [
        {
          id: '5e7a0002',
          name: 'flow remote',
          tool: 'flow 2026.12.4',
          peerUuid: MAC_M2,
          peerName: 'mac-m2',
          ttlSeconds: 3 * DAY,
          declined: [5],
          entries: [
            { id: 'flow-status', text: 'flow status', times: 20 },
            { id: 'flow-list', text: 'flow list --json', for: '7d', status: 'renew', why: 'it was allowed for 7 days and expired' },
            { id: 'flow-logs', text: 'flow logs --last', for: '1d', status: 'different' },
            { id: 'flow-history', text: 'flow history', times: 5, status: 'already-allowed' },
            { id: 'flow-stop', text: 'flow stop <flowId:name>', times: 1 },
            { id: 'flow-reset', text: 'flow reset --hard', status: 'refused', note: 'this text can never be allowed: a command that destroys state is refused by the grammar of the allow list' },
          ],
        },
      ];
      break;
    case 'requests-set-resolved':
      // Two sets on this machine: Allow the first (untick its last entry: it is marked declined), Deny the second with a reason. Both leave the page.
      own.sets = [
        taskSet('5e7a0001', { entries: taskEntries.slice(0, 3) }),
        { id: '5e7a0003', name: 'queue remote', tool: 'queue 2026.12.2', peerUuid: MAC_M2, peerName: 'mac-m2', ttlSeconds: 7200, entries: [{ id: 'queue-peek', text: 'queue peek', for: '1d' }, { id: 'queue-drop', text: 'queue drop <jobId:hexid(8)>', times: 3 }] },
      ];
      break;
    case 'requests-set-error':
      // The set ended on its machine meanwhile (withdrawn by its caller): the mark and the Deny are refused with the sentence of that machine, and thinkcentre cannot read its sets.
      own.sets = [taskSet('5e7a0001', { entries: taskEntries.slice(0, 3) })];
      think.setsError = 'allow-sets.json is damaged (unexpected token at line 3): delete it on thinkcentre, the callers send their manifests again';
      state.setsState = emptySetsState('the set "task remote" already ended: withdrawn by its caller. Nothing to resolve (`machine requests midgard2` lists the sets that wait)');
      break;
    case 'requests-after-allow': {
      // The state of the one-table layout after an Allow (#316). Refused: a long single command with an env prefix, and a short one to Allow (the green banner). Sets on this machine: 18 commands
      // to Allow (the answered row opens on its Installed card) and 13 that wait for 167 h 17 min (the State cell says the hours left).
      own.pending = [
        { peerUuid: MIDGARD2, peerName: 'midgard2', shell: 'sh', command: 'env XDG_RUNTIME_DIR=/run/user/1000 systemctl --user daemon-reload', count: 1, lastSeenAgoSeconds: 1440 },
        { peerUuid: MIDGARD2, peerName: 'midgard2', shell: 'sh', command: 'machine --version', count: 2, lastSeenAgoSeconds: 600 },
      ];
      own.held = [];
      think.held = [];
      think.pending = [];
      own.sets = [
        { id: '5e7a0010', name: 'todo factory box setup', peerUuid: MIDGARD2, peerName: 'midgard2', ttlSeconds: 3000, askedSecondsAgo: 1320, entries: Array.from({ length: 18 }, (_, i) => ({ id: `box-${i + 1}`, text: `ls /srv/box/step-${i + 1}`, times: 1 })) },
        { id: '5e7a0011', name: 'flow remote', tool: 'flow 2026.12.4', peerUuid: MIDGARD2, peerName: 'midgard2', ttlSeconds: 167 * 3600 + 17 * 60, askedSecondsAgo: 2580, entries: Array.from({ length: 13 }, (_, i) => ({ id: `flow-${i + 1}`, text: `ls /srv/flow/job-${i + 1}`, for: '1d' })) },
      ];
      break;
    }
    case 'requests-set-aliases':
      // A set whose entries USE command aliases (`<@flow>`, `<@sbx>`): the page shows the alias tag. The mock proposes no alias definition, only the entries.
      own.sets = [
        taskSet('5e7a0004', {
          name: 'flow remote',
          entries: [
            { id: 'flow-status', text: '<@flow> status', times: 5 },
            { id: 'flow-show', text: '<@flow> show <flowId:name>', times: 5 },
            { id: 'sbx-list', text: '<@sbx> list --json', for: '1d' },
            { id: 'both', text: '<@flow> export | <@sbx> push', times: 1 },
            { id: 'task-list', text: 'task list --json', for: '30d' },
          ],
        }),
      ];
      break;
    case 'requests-set-proposed-aliases':
      // The set the owner reported (MACH-232): the manifest defines 4 aliases, only <@sbx> is used by an entry; git, node and npm are used by none. Everything is ticked by default; the unused three say why and give the command that defines them.
      own.sets = [
        taskSet('5e7a0030', {
          name: 'sbx on mac-m2',
          peerUuid: MAC_M2,
          peerName: 'mac-m2',
          aliases: [
            { name: 'git', text: 'git' },
            { name: 'node', text: 'node' },
            { name: 'npm', text: 'npm' },
            { name: 'sbx', text: 'sbx --json' },
          ],
          entries: [
            { id: 'sbx-list', text: '<@sbx> list --json', for: '30d' },
            { id: 'task-list', text: 'task list --json', for: '30d' },
          ],
        }),
      ];
      break;
    case 'requests-local-peer':
      // thinkcentre manages its own allow list (policy mode local): one held request and one set there, nothing else.
      own.held = [];
      own.pending = [];
      think.policyMode = 'local';
      think.pending = [];
      think.held = [think.held[0] as NonNullable<typeof think.held[0]>];
      think.sets = [taskSet('5e7a0020', { peerUuid: MAC_M2, peerName: 'mac-m2' })];
      break;
    case 'requests-local-mixed':
      // The state the owner saw (MACH-233): a machine in policy mode local (thinkcentre) with a REFUSED request (shell cmd, "machine status", 3 h ago), a WAITING request and a WAITING set. Nothing can be signed from the page.
      own.held = [];
      own.pending = [];
      think.policyMode = 'local';
      think.pending = [{ peerUuid: '55555555-5555-4555-8555-555555555555', peerName: 'yoga6', shell: 'cmd', command: 'machine status', count: 1, lastSeenAgoSeconds: 3 * 3600 }];
      think.held = [think.held[0] as NonNullable<typeof think.held[0]>];
      think.sets = [taskSet('5e7a0020', { peerUuid: MAC_M2, peerName: 'mac-m2' })];
      break;
    case 'requests-local-self':
      // This machine itself is in policy mode local: one held request and one set on its own page.
      own.policyMode = 'local';
      own.held = [own.held[0] as NonNullable<typeof own.held[0]>];
      own.pending = [];
      own.sets = [taskSet('5e7a0021')];
      break;
    case 'requests-set-expiring':
      // One set ends 25 s after the scenario starts: the page counts it down to "expired" (the mock lists no set whose time ran out). Nothing else is listed.
      own.held = [];
      own.pending = [];
      own.sets = [taskSet('5e7a0040', { ttlSeconds: 25, askedSecondsAgo: 500 })];
      break;
    case 'requests-set-flow-13':
      // The set the owner reported (MACH-255): 13 commands of "flow remote", the same shell, nine typed ones that accept any value, one that starts a job. Allow shows ONE legend and ONE shell.
      own.held = [];
      own.pending = [];
      own.sets = [
        {
          id: '5e7a0055',
          name: 'flow remote',
          tool: 'flow 2026.12.4',
          peerUuid: '55555555-5555-4555-8555-555555555555',
          peerName: 'yoga6',
          ttlSeconds: 86_100,
          entries: [
            'flow status',
            'flow history --json',
            'flow history --json -n <n:int(1,500)>',
            'flow history --json -n <n:int(1,500)> --offset <o:int(0,100000)>',
            'flow history --json --status <s:enum(completed|failed|running|queued)>',
            'flow history --json --flow <f:name(dot)>',
            'flow history --json -n <n:int(1,500)> --flow <f:name(dot)>',
            'flow show <f:name(dot)> --json',
            'flow versions <f:name(dot)>',
            'flow run <f:name(dot)> -p <p:name(dot)> --json',
            'flow run <f:name(dot)> -p <p:name(dot)> --wait --timeout <t:duration(1,86400)> --json',
            'flow show <e:name(dot)>',
            'flow run "$(npm root -g)/@wadeck-app/flow-cli/sandbox-image/build-sandbox-image.yml" -p flow-probe',
          ].map((text, i) => ({ id: `flow-${i + 1}`, text, for: '1d' })),
        },
      ];
      break;
    case 'requests-sets-unreadable':
      own.sets = [];
      own.setsError = 'The daemon is older than this page and does not know allow sets: update it with `machine cli update` and restart it. Sets of commands asked for by callers are not shown until then.';
      break;
  }
  return state;
}
