import { machinesSeed } from './machinesSeeds.js';
import type { HeldSeed, PendingSeed, RequestsMachineSeed, RequestsState } from './machinesRequestsState.js';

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
const pending = (peer: 'midgard2' | 'thinkcentre' | 'mac-m2', command: string, count: number): PendingSeed => ({
  peerUuid: peer === 'midgard2' ? MIDGARD2 : peer === 'thinkcentre' ? THINKCENTRE : MAC_M2,
  peerName: peer,
  shell: 'sh',
  command,
  count,
});

export const REQUESTS_SEED_NAMES = ['requests-two-peers', 'requests-peer-unreachable', 'requests-peer-too-old', 'requests-truncated', 'requests-deny-refused', 'requests-bad-placeholder'] as const;
export type RequestsSeedName = (typeof REQUESTS_SEED_NAMES)[number];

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
    case 'requests-peer-too-old':
      mac.mode = 'too-old';
      break;
    case 'requests-truncated':
      // The peer answers the 100 newest groups of 130 and says so.
      mac.pending = Array.from({ length: 100 }, (_, i) => pending(i % 2 === 0 ? 'thinkcentre' : 'midgard2', `ls /srv/job-${100 - i}`, 1 + (i % 4)));
      mac.pendingTotal = 130;
      break;
    case 'requests-deny-refused':
      denyRefused = true;
      break;
    case 'requests-bad-placeholder':
      // A command whose second word is an angle bracket that is not a complete placeholder (<label:type>): the policy cannot hold it, the Allow derivation refuses it (decision 125).
      mac.held = [held('req-mac-bad', 'midgard2', 'git <name>', 1560, 40)];
      break;
  }
  return { machines: machinesSeed('two-trusted-peers'), startedAtMs, byMachine, denyRefused, gone: [] };
}
