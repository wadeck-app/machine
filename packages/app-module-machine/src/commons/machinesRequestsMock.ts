import { allowContext, denyRequest, listRequests, remoteRequests, requestsAdminKey, requestsMachines, submitAllow, type RequestsState, type RequestsStep } from './machinesRequestsState.js';
import { adminActionFailedAnswer } from './adminActionFailedMock.js';
import { MODULE_PREFIX, type MockRoutes } from './mockRoutes.js';

// The routes of the Requests page on mock data (the dev-only scenarios of the module): the pure state machine (machinesRequestsState.ts) with its state kept in a
// closure, so that a Deny or an Allow changes what the next pull returns, and the held requests count down with the clock of the browser. BROWSER-SAFE.

const READ_MS = 120;
// A pull asks the peers one after the other over the network: a visible delay.
const PULL_MS = 400;
const WRITE_MS = 500;

export function requestsRoutes(seed: RequestsState, clock: () => number = Date.now): MockRoutes {
  let state = seed;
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
    [key('POST /requests/remote')]: (req) => run((s) => remoteRequests(s, req.body, clock()), PULL_MS),
    [key('POST /deny')]: (req) => run((s) => denyRequest(s, req.body), WRITE_MS),
    [key('GET /allow/:machine')]: (req) => run((s) => allowContext(s, req.params['machine'] ?? ''), READ_MS),
    [key('POST /allow')]: (req) => run((s) => submitAllow(s, req.body), WRITE_MS),
    // A failed admin action reported by the page (decision 125): the real route writes an audit line, a scenario writes nothing and says ok.
    [key('POST /admin-action-failed')]: (req) => adminActionFailedAnswer(req.body),
    // The count of the Candidacies tab (the shell reads it whatever page is faked): a fake 0, never the real backend.
    [key('GET /candidacies')]: () => ({ status: 200, body: { count: 0 } }),
  };
}
