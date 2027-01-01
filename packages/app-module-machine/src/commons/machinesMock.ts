import { aliasesApply, aliasesContext, renameApply, renameContext, type AliasesRequest, type RenameRequest } from './machinesActionsState.js';
import { noticeRecipientsApply, noticeRecipientsContext, type NoticeRecipientsRequest } from './noticeRecipientsState.js';
import { listMachines, machinesAdminIdentity, machinesAdminKey, retryDelivery, revokeApply, revokeContext, type MachinesState, type MachinesStep, type RevokeRequest } from './machinesState.js';
import { adminActionFailedAnswer } from './adminActionFailedMock.js';
import { MODULE_PREFIX, type MockRoutes } from './mockRoutes.js';

// The eleven routes of the Machines page on mock data (the dev-only scenarios of the module): the pure state machine (machinesState.ts) with its state kept in a closure,
// so that a Revoke changes what the next GET /machines returns. BROWSER-SAFE: no import of another package, no Node API.

const READ_MS = 120;
// Revoke signs, installs, then delivers: a visible wait for the busy state of the dialog.
const WRITE_MS = 600;

/** The routes of one scenario, `seed` being its initial state. Every call builds a new state: the closure of `create()`, so Reset starts again. */
export function machinesRoutes(seed: MachinesState): MockRoutes {
  let state = seed;
  const run = <T>(step: (current: MachinesState) => MachinesStep<T>, delayMs: number): { status: number; body: unknown; delayMs: number } => {
    const out = step(state);
    state = out.state;
    return { status: out.answer.status, body: out.answer.body, delayMs };
  };
  const key = (route: string): string => `${route.slice(0, route.indexOf(' '))} ${MODULE_PREFIX}${route.slice(route.indexOf(' ') + 1)}`;
  return {
    [key('GET /machines')]: () => run((s) => listMachines(s), READ_MS),
    [key('GET /admin-key')]: () => run((s) => machinesAdminKey(s), READ_MS),
    [key('GET /admin-identity')]: () => run((s) => machinesAdminIdentity(s), READ_MS),
    [key('GET /revoke-context/:uuid')]: (req) => run((s) => revokeContext(s, req.params['uuid'] ?? ''), READ_MS),
    [key('POST /revoke')]: (req) => run((s) => revokeApply(s, req.body as RevokeRequest), WRITE_MS),
    [key('GET /rename-context/:uuid')]: (req) => run((s) => renameContext(s, req.params['uuid'] ?? ''), READ_MS),
    [key('POST /rename')]: (req) => run((s) => renameApply(s, req.body as RenameRequest), WRITE_MS),
    [key('GET /aliases-context')]: () => run((s) => aliasesContext(s), READ_MS),
    [key('POST /aliases')]: (req) => run((s) => aliasesApply(s, req.body as AliasesRequest), WRITE_MS),
    [key('GET /notice-recipients-context')]: () => run((s) => noticeRecipientsContext(s), READ_MS),
    [key('POST /notice-recipients')]: (req) => run((s) => noticeRecipientsApply(s, req.body as NoticeRecipientsRequest), WRITE_MS),
    // Asked before that retry (MACH-361): a scenario wakes nothing, never the real backend.
    [key('POST /wake')]: () => ({ status: 200, body: { ok: true, woke: false } }),
    [key('POST /delivery-retry')]: (req) => run((s) => retryDelivery(s, req.body), WRITE_MS),
    // A failed admin action reported by the page (decision 125): the real route writes an audit line, a scenario writes nothing and says ok.
    [key('POST /admin-action-failed')]: (req) => adminActionFailedAnswer(req.body),
    // The tab counts of the manifest (the shell reads them whatever page is faked): a fake 0, never the real backend.
    [key('GET /requests')]: () => ({ status: 200, body: { count: 0 } }),
    [key('GET /candidacies')]: () => ({ status: 200, body: { count: 0 } }),
  };
}
