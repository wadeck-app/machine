import { requestsSeed } from './machinesRequestsSeeds.js';
import type { RequestsState } from './machinesRequestsState.js';

// The scenario `requests-history`: the `requests-two-peers` state plus the history of this machine after several approvals (the table "History of this machine"), to see
// Clear history, the cleared state and Show cleared. Made-up data only. BROWSER-SAFE.

const row = (agoSeconds: number, peerText: string, kind: string, text: string) => ({ agoSeconds, peerText, kind, text });

export function requestsHistorySeed(startedAtMs: number): RequestsState {
  const state = requestsSeed('requests-two-peers', startedAtMs);
  state.history = [
    row(20, 'thinkcentre', 'held', 'held uname -a, waiting for approval'),
    row(95, 'mac-m2', 'run', 'ran systemctl status nginx: exit 0 in 0.2 s'),
    row(130, 'midgard2', 'admin', 'policy v7 installed, allowed systemctl status <unit:name(dot)>'),
    row(131, 'mac-m2', 'held', 'held systemctl status nginx, waiting for approval'),
    row(400, 'thinkcentre', 'run', 'ran df -h: exit 0 in 0.1 s'),
    row(430, 'midgard2', 'admin', 'policy v6 installed, allowed df -h'),
    row(431, 'thinkcentre', 'held', 'held df -h, waiting for approval'),
    row(900, 'mac-m2', 'refused', 'refused free -m: not allowed'),
    row(2400, 'thinkcentre', 'run', 'ran journalctl -n 50: exit 0 in 0.4 s'),
    row(2460, 'midgard2', 'admin', 'policy v5 installed, allowed journalctl -n 50'),
  ];
  return state;
}
