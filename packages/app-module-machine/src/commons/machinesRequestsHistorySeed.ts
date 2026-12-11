import { requestsSeed } from './machinesRequestsSeeds.js';
import type { HistorySeedRow, RequestsState } from './machinesRequestsState.js';
import { historyTextTitle, shortHistorySentence } from './historySentence.js';

// The scenario `requests-history`: the `requests-two-peers` state plus the history of this machine after several approvals (the table "History of this machine"), to see
// Clear history, the cleared state and Show cleared. Made-up data only. BROWSER-SAFE.

type Extra = Pick<HistorySeedRow, 'kindTitle' | 'kindTone' | 'textTitle'>;
// The page says at most 10 words; the whole sentence goes first in the tooltip (the backend does the same, historySentence.ts).
const row = (agoSeconds: number, peerText: string, kind: string, full: string, extra: Extra = {}): HistorySeedRow => {
  const text = shortHistorySentence(full);
  const textTitle = historyTextTitle(full, text, extra.textTitle);
  return { agoSeconds, peerText, kind, text, ...extra, ...(textTitle !== undefined ? { textTitle } : {}) };
};

// The wording, tone and tooltips of the real page (explainHistory of machine-core, no import here: browser-safe). requestsHistoryMock.test.ts checks the three rows that
// carry them against the real function, so the scenario cannot drift from the page.
const SESSION_TITLE = 'Something about a connection with a machine, a request that waits, or the daemon itself';
const REFUSED_TITLE = 'A request this machine refused: nothing ran';

export function requestsHistorySeed(startedAtMs: number): RequestsState {
  const state = requestsSeed('requests-two-peers', startedAtMs);
  state.history = [
    row(20, 'thinkcentre', 'held', 'held uname -a, waiting for approval'),
    row(95, 'mac-m2', 'run', 'ran systemctl status nginx: exit 0 in 0.2 s'),
    row(130, '-', 'session', 'The daemon was stopped on request (a stop command, also used to restart it after an update): it cut 1 held request(s) and 0 running command(s)', {
      kindTitle: SESSION_TITLE,
      kindTone: 'warning',
      textTitle: 'daemon-stopping (reason: command, holds: 1, running: 0)',
    }),
    row(131, 'mac-m2', 'held', 'held systemctl status nginx, waiting for approval'),
    row(400, 'thinkcentre', 'run', 'ran df -h: exit 0 in 0.1 s'),
    row(430, 'thinkcentre', 'session', 'thinkcentre told us a request ended: it was allowed', { kindTitle: SESSION_TITLE, kindTone: 'success', textTitle: 'request-notice-end (outcome: allowed, id: r-1)' }),
    row(431, 'thinkcentre', 'held', 'held df -h, waiting for approval'),
    row(900, 'mac-m2', 'refused', 'refused free -m: not allowed'),
    row(2400, 'thinkcentre', 'run', 'ran journalctl -n 50: exit 0 in 0.4 s'),
    row(2460, 'mac-m2', 'refused', 'Refused: mac-m2 sent a message this version does not know: update the machines (machine cli update)', {
      kindTitle: REFUSED_TITLE,
      kindTone: 'warning',
      textTitle: 'refused (reason: unknown-message)',
    }),
  ];
  return state;
}
