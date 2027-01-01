import {
  adminIdentity,
  adminKey,
  advanceClock,
  approveCandidacy,
  approveContext,
  distribute,
  keepApprovalCode,
  listCandidacies,
  rebase,
  rejectCandidacy,
  retryDelivery,
  type CandidaciesState,
  type Step,
} from './candidaciesState.js';
import { IDLE, loginCancel, loginStart, loginStatus, type LoginMock, type LoginStep } from './adminLoginMock.js';
import { adminActionFailedAnswer } from './adminActionFailedMock.js';
import { MODULE_PREFIX, type MockRoutes } from './mockRoutes.js';
import type { ApprovalCodeRequest, ApproveRequest, DistributeRequest } from './routeContracts.js';

// The eleven routes of the Candidacies page on mock data (the dev-only scenarios of the module). The pure state machine (candidaciesState.ts) does the work; this file
// only keeps its state in a closure, so that Approve / Reject change what the next GET returns, and follows the clock of the browser, so that ages grow and a candidacy
// expires as it would for real. BROWSER-SAFE: no import of another package, no Node API.

// Small delays so the busy states of the page (signing, sending) can be seen; a read is near instant.
const READ_MS = 120;
const WRITE_MS = 450;

/** The name of the machine the page sends with a rejection (it only words the message), when it is a text. */
const nameOf = (body: unknown): string | undefined => {
  const name = typeof body === 'object' && body !== null ? (body as { name?: unknown }).name : undefined;
  return typeof name === 'string' ? name : undefined;
};

/**
 * The routes of one scenario, `seed` being its initial state (a seed JSON). `clock` returns the epoch seconds of "now": the seed is moved to it once (ages stay as
 * written in the seed) and then advances with it. Every call builds a new state: the closure of `create()` of the scenario, so Reset starts again.
 */
export function candidaciesRoutes(seed: CandidaciesState, clock: () => number, options: { readonly writeDelayMs?: number } = {}): MockRoutes {
  // Only approve and approve-distribute (the signature and the delivery) are slowed by `writeDelayMs`, to look at the busy lines of the dialog.
  const SLOW_MS = options.writeDelayMs ?? WRITE_MS;
  let state = rebase(seed, Math.floor(clock()));
  let last = Math.floor(clock());
  // The relay login started from the page (adminLoginMock.ts): kept here, not in the seed, because it is what the user does, not where the scenario starts.
  let login: LoginMock = IDLE;

  const run = <T>(step: (current: CandidaciesState) => Step<T>, delayMs: number): { status: number; body: unknown; delayMs: number } => {
    const now = Math.floor(clock());
    if (now > last) {
      state = advanceClock(state, now - last).state;
      last = now;
    }
    const out = step(state);
    state = out.state;
    return { status: out.answer.status, body: out.answer.body, delayMs };
  };

  const loginRun = (step: (now: number, needsToken: boolean) => LoginStep, delayMs: number): { status: number; body: unknown; delayMs: number } => {
    const now = Math.floor(clock());
    // Only the scenario with no admin relay token can log in: anywhere else the daemon would refuse (a token is never replaced from the page).
    const out = step(now, state.relayError?.kind === 'relay_not_configured');
    login = out.login;
    if (out.tokenSaved) {
      state = { ...state, relayError: null };
    }
    return { status: out.answer.status, body: out.answer.body, delayMs };
  };

  const key = (route: string): string => `${route.slice(0, route.indexOf(' '))} ${MODULE_PREFIX}${route.slice(route.indexOf(' ') + 1)}`;
  return {
    [key('GET /candidacies')]: () => run((s) => listCandidacies(s), READ_MS),
    [key('GET /admin-key')]: () => run((s) => adminKey(s), READ_MS),
    [key('GET /admin-identity')]: () => run((s) => adminIdentity(s), READ_MS),
    [key('GET /approve-context/:uuid')]: (req) => run((s) => approveContext(s, req.params['uuid'] ?? ''), READ_MS),
    [key('POST /candidacies/:id/approve')]: (req) => run((s) => approveCandidacy(s, req.params['id'] ?? '', req.body as ApproveRequest), SLOW_MS),
    [key('POST /candidacies/:id/reject')]: (req) => run((s) => rejectCandidacy(s, req.params['id'] ?? '', nameOf(req.body)), WRITE_MS),
    [key('POST /approve-distribute')]: (req) => run((s) => distribute(s, req.body as DistributeRequest), SLOW_MS),
    // Asked before that retry (MACH-361): a scenario wakes nothing, never the real backend.
    [key('POST /wake')]: () => ({ status: 200, body: { ok: true, woke: false } }),
    [key('POST /delivery-retry')]: (req) => run((s) => retryDelivery(s, req.body), WRITE_MS),
    // A failed admin action reported by the page (decision 125): the real route writes an audit line, a scenario writes nothing and says ok.
    [key('POST /admin-action-failed')]: (req) => adminActionFailedAnswer(req.body),
    // The count of the Requests tab (the shell reads it whatever page is faked): a fake 0, never the real backend.
    [key('GET /requests')]: () => ({ status: 200, body: { count: 0 } }),
    [key('POST /approval-codes')]: (req) => run((s) => keepApprovalCode(s, req.body as ApprovalCodeRequest), READ_MS),
    [key('GET /admin-login')]: () => loginRun((now) => loginStatus(login, now), READ_MS),
    [key('POST /admin-login')]: () => loginRun((now, needsToken) => loginStart(login, now, needsToken), WRITE_MS),
    [key('POST /admin-login/cancel')]: () => loginRun(() => loginCancel(login), READ_MS),
  };
}
