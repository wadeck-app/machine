import { requestsSeed } from './machinesRequestsSeeds.js';
import type { HeldSeed, RequestsState } from './machinesRequestsState.js';

// The scenario `requests-long-command`: the `requests-two-peers` state plus held requests whose command does not fit a line (a command with a line break is refused at once to the caller, decision 123: never held), to see the Allow forms (dialog, card, batch bar)
// with it. Made-up data only. BROWSER-SAFE.

const MIDGARD2 = '11111111-1111-4111-8111-111111111111';
const THINKCENTRE = '22222222-2222-4222-8222-222222222222';

const LONG = 'find /var/log -type f -name "*.log" -mtime +30 -size +100M -print0 | xargs -0 ls -l | sort -k5 -n | tail -n 20 && echo done-with-the-report';
const SECOND = 'tar --create --gzip --file /srv/backups/exports-2026-11-29.tar.gz --exclude="*.tmp" --exclude="cache/*" /srv/data/exports/2026 && sha256sum /srv/backups/exports-2026-11-29.tar.gz';

const held = (id: string, peerUuid: string, peerName: string, command: string): HeldSeed => ({ id, peerUuid, peerName, shell: 'sh', command, ttlSeconds: 1500, askedSecondsAgo: 30 });

export function requestsLongSeed(startedAtMs: number): RequestsState {
  const state = requestsSeed('requests-two-peers', startedAtMs);
  const self = state.byMachine[MIDGARD2];
  const think = state.byMachine[THINKCENTRE];
  if (self === undefined || think === undefined) {
    throw new Error('requests-two-peers no longer holds midgard2 and thinkcentre: update requestsLongSeed');
  }
  self.held.push(held('req-self-long', THINKCENTRE, 'thinkcentre', LONG));
  think.held.push(held('req-think-long', MIDGARD2, 'midgard2', SECOND));
  return state;
}
