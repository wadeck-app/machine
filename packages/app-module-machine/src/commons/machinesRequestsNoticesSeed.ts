import { requestsSeed } from './machinesRequestsSeeds.js';
import type { RequestsMachineSeed, RequestsState } from './machinesRequestsState.js';

// The scenario `requests-notices`: the `requests-two-peers` state with thinkcentre unreachable, plus two notices it reported earlier (one held, one refused), listed without unlocking the key.
// Made-up data only. BROWSER-SAFE.

const THINKCENTRE = '22222222-2222-4222-8222-222222222222';

export function requestsNoticesSeed(startedAtMs: number): RequestsState {
  const state = requestsSeed('requests-two-peers', startedAtMs);
  const receivedAt = Math.floor(startedAtMs / 1000) - 600;
  const base = { machine: THINKCENTRE, machineName: 'thinkcentre', peerText: 'mac-m2', peer: '33333333-3333-4333-8333-333333333333', shell: 'sh', commandTruncated: false, receivedAt };
  // thinkcentre does not answer the page's own pull (peek or signed): the page lists its REPORTED rows instead of its live ones, with the one line that says why.
  (state.byMachine[THINKCENTRE] as RequestsMachineSeed).mode = 'unreachable';
  state.notices = [
    { ...base, id: 'notice-held-01', command: 'systemctl restart nginx', state: 'held', secondsLeft: 1200 },
    { ...base, id: 'notice-refused-01', command: 'df -h /srv/data', state: 'refused', secondsLeft: null },
  ];
  state.expired = [
    { ...base, id: 'notice-expired-01', command: 'journalctl -u nginx --since yesterday', state: 'held', secondsLeft: 0, receivedAt: receivedAt - 3600 },
    { ...base, id: 'notice-expired-02', command: 'tar --create --gzip --file /srv/backups/exports-2026-11-29.tar.gz --exclude="*.tmp" /srv/data/exports/2026 && sha256sum /srv/backups/exports-2026-11-29.tar.gz', state: 'held', secondsLeft: 0, receivedAt: receivedAt - 7200 },
  ];
  return state;
}
