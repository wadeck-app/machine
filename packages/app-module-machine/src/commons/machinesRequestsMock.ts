import { allowContext, denyRequest, listRequests, policyRead, resolveAllowSet, peekRequests, remoteRequests, requestsAdminKey, requestsMachines, retryAllowDelivery, submitAllow, type RequestsState, type RequestsStep } from './machinesRequestsState.js';
import { adminActionFailedAnswer } from './adminActionFailedMock.js';
import { MODULE_PREFIX, type MockRoutes } from './mockRoutes.js';

// The routes of the Requests page on mock data (the dev-only scenarios of the module): the pure state machine (machinesRequestsState.ts) with its state kept in a
// closure, so that a Deny or an Allow changes what the next pull returns, and the held requests count down with the clock of the browser. BROWSER-SAFE.

const READ_MS = 120;
// A pull asks the peers one after the other over the network: a visible delay.
const PULL_MS = 400;
const WRITE_MS = 500;
// How long a scenario holds an allowed request before the target reports its release.
const HOLD_MOCK_MS = 6000;
// The held command whose target denies it after the Allow (dev-only: to see the failed state of the card).
const REFUSED_MOCK_COMMAND = 'systemctl status nginx';

export function requestsRoutes(seed: RequestsState, clock: () => number = Date.now): MockRoutes {
  let state = seed;
  const askedAt = new Map<string, number>();
  const run = <T>(step: (current: RequestsState) => RequestsStep<T> | { state: RequestsState; answer: { status: number; body: unknown } }, delayMs: number): { status: number; body: unknown; delayMs: number } => {
    const out = step(state);
    state = out.state;
    return { status: out.answer.status, body: out.answer.body, delayMs };
  };
  const key = (route: string): string => `${route.slice(0, route.indexOf(' '))} ${MODULE_PREFIX}${route.slice(route.indexOf(' ') + 1)}`;
  return {
    [key('GET /requests')]: () => run((s) => listRequests(s, clock()), READ_MS),
    [key('GET /machines')]: () => run((s) => requestsMachines(s), READ_MS),
    [key('GET /admin-key')]: () => run((s) => requestsAdminKey(s), READ_MS),
    // Asked before that read (MACH-260): a scenario wakes nothing, never the real backend.
    [key('POST /wake')]: () => ({ status: 200, body: { ok: true, woke: false } }),
    // The read of the policy of a target before a change of it (MACH-174): the answer of the daemon, per scenario state.
    [key('POST /policy-read')]: (req) => run((s) => policyRead(s, req.body), PULL_MS),
    [key('POST /requests/remote')]: (req) => run((s) => remoteRequests(s, req.body, clock()), PULL_MS),
    // The same list WITHOUT the admin key (D-requests-peek): what the page pulls while the key is locked.
    [key('POST /requests/peek')]: (req) => run((s) => peekRequests(s, req.body, clock()), PULL_MS),
    [key('POST /deny')]: (req) => run((s) => denyRequest(s, req.body), WRITE_MS),
    [key('POST /allow-sets/resolve')]: (req) => run((s) => resolveAllowSet(s, req.body), WRITE_MS),
    [key('GET /allow/:machine')]: (req) => run((s) => allowContext(s, req.params['machine'] ?? ''), READ_MS),
    [key('POST /allow')]: (req) => run((s) => submitAllow(s, req.body), WRITE_MS),
    // Retry delivery of a policy Allow that was offline (#279): what the daemon answers for the retained policy.
    [key('POST /delivery-retry')]: (req) => run((s) => retryAllowDelivery(s, req.body), WRITE_MS),
    // The end of the hold the card of an Allow waits for: held 6 s after the first question of a request, then ended allowed (so a scenario can show Released).
    [key('GET /hold-progress/:machine/:id')]: (req) => {
      const id = req.params['id'] ?? '';
      const first = askedAt.get(id) ?? clock();
      askedAt.set(id, first);
      if (clock() - first < HOLD_MOCK_MS) {
        return { status: 200, body: { state: 'held' }, delayMs: READ_MS };
      }
      // A target that refuses it after all (the failed card of the Allow): the command named by REFUSED_MOCK_COMMAND.
      const refused = Object.values(seed.byMachine).some((m) => m.held.some((h) => h.id === id && h.command === REFUSED_MOCK_COMMAND));
      return { status: 200, body: { state: 'ended', outcome: refused ? 'denied' : 'allowed' }, delayMs: READ_MS };
    },
    // A failed admin action reported by the page (decision 125): the real route writes an audit line, a scenario writes nothing and says ok.
    [key('POST /admin-action-failed')]: (req) => adminActionFailedAnswer(req.body),
    // The count of the Candidacies tab (the shell reads it whatever page is faked): a fake 0, never the real backend.
    [key('GET /candidacies')]: () => ({ status: 200, body: { count: 0 } }),
  };
}
