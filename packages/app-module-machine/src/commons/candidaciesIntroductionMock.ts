import { adminIdentity, adminKey, advanceClock, approveCandidacy, approveContext, distribute, keepApprovalCode, rebase, retryDelivery, type CandidaciesState, type Step } from './candidaciesState.js';
import { MODULE_PREFIX, type MockRoutes } from './mockRoutes.js';
import type { ApprovalCodeRequest, ApproveRequest, DistributeAnswer, DistributeRequest } from './routeContracts.js';

// The acceptance window of "Add a machine" on mock data (the dev-only scenarios of the Candidacies page): the three routes GET /introduction, POST /introduction and
// POST /introduction/close, answering what the daemon answers (machine-cli introductionService.ts; the page reads both with the same parsers, proved in
// candidaciesIntroductionMock.test.ts). The state is kept in a closure and moved on by the clock of the browser: a window expires as it would for real. The PIN is in the answer of the
// opening only, never in a status. BROWSER-SAFE: no import of another package, no Node API. The PIN is a fixture (a fixed value with a leading zero), not a secret.
//
// Given the state of an approval (`approval`: a seed of the Candidacies scenarios, whose first candidacy is the machine that joins), the routes of the decision too: the list of the window, approve,
// reject, and what the signing flow of the page needs (the admin key, the context of the candidate, the delivery). The decision closes the window (decided), like the daemon. Without it only the
// three routes of the window are answered, so a relay scenario never has its own approval routes overridden.

export const INTRODUCTION_SEED_NAMES = [
  'introduction-open',
  'introduction-candidate-waiting',
  'introduction-open-after-reload',
  'introduction-approve-delivered',
  'introduction-approve-delivery-failed',
  'introduction-approve-not-connected',
  'introduction-failure-cap',
  'introduction-expired',
] as const;
export type IntroductionSeedName = (typeof INTRODUCTION_SEED_NAMES)[number];

const READ_MS = 120;
const WRITE_MS = 450;
/** The life of a window, as the daemon (15 minutes at most). */
const WINDOW_SECONDS = 900;
/** The machine of the scenarios dials in this long after the opening (and again this long after its connection ended). */
const CANDIDATE_AFTER_SECONDS = 8;
const MOCK_PIN = '0427';
const ADDRESSES = ['192.0.2.20:47921', 'midgard2.local:47921'];

type CloseReason = 'decided' | 'closed' | 'timeout' | 'failure-cap' | 'stopped';

interface Candidate {
  id: string;
  name: string;
  hostname: string;
  address: string;
  connected: boolean;
  status: 'pending' | 'approved' | 'rejected';
}

const CANDIDATE: Candidate = { id: 'intro-mac-m2', name: 'mac-m2', hostname: 'mac-m2.local', address: '192.0.2.30:50412', connected: true, status: 'pending' };

interface Window {
  open: boolean;
  /** Epoch seconds, while open. */
  expiresAt: number | undefined;
  closedBecause: CloseReason | undefined;
  failures: number | undefined;
  /** Epoch seconds when the candidate dials in; undefined: it does not (or it is there already, see `candidate`). */
  candidateAt: number | undefined;
  candidate: Candidate | undefined;
  /** Epoch seconds when a candidate whose connection ended dials in again. */
  reconnectAt?: number;
}

// The seeds where a window is already open with the machine connected and no PIN (a page reloaded), the ones that start the approval at once.
const OPEN_WITH_CANDIDATE: readonly IntroductionSeedName[] = ['introduction-open-after-reload', 'introduction-approve-delivered', 'introduction-approve-delivery-failed', 'introduction-approve-not-connected'];

const initial = (seed: IntroductionSeedName, now: number): Window => {
  switch (seed) {
    case 'introduction-failure-cap':
      return { open: false, expiresAt: undefined, closedBecause: 'failure-cap', failures: 3, candidateAt: undefined, candidate: undefined };
    case 'introduction-expired':
      return { open: false, expiresAt: undefined, closedBecause: 'timeout', failures: 0, candidateAt: undefined, candidate: undefined };
    default:
      if (OPEN_WITH_CANDIDATE.includes(seed)) {
        return { open: true, expiresAt: now + 600, closedBecause: undefined, failures: 1, candidateAt: undefined, candidate: CANDIDATE };
      }
      return { open: false, expiresAt: undefined, closedBecause: undefined, failures: undefined, candidateAt: undefined, candidate: undefined };
  }
};

/** What the delivery of the documents of a machine that lost its introduction connection says (`machine-cli` deliveryMachines + formatDistribution): the approval stands, the retry command is exact. */
const failedDelivery = (planned: DistributeAnswer): DistributeAnswer => {
  const retry = planned.retry;
  const cause = '"mac-m2" is no longer connected (its connection ended): the documents were not delivered, send them again later with `machine admin resend`';
  return {
    ...planned,
    failed: true,
    text: {
      out: planned.machines.filter((m) => m.name !== 'mac-m2').map((m) => `[ok] Delivered directly to ${m.name} (installed, 0.1 s)\n`).join(''),
      err: `[error] mac-m2: its introduction connection ended before the documents were handed over (${cause})\n[warn] the approval stands: nothing was undone. Run \`${retry}\` to send what is missing; it is safe to run again\n`,
    },
    machines: planned.machines.map((m) => (m.name === 'mac-m2' ? { ...m, state: 'failed' as const, code: 'unreachable', reason: 'its introduction connection ended', cause, next: `Run \`${retry}\` once the machine is back` } : m)),
  };
};

/** The state of the approval of a scenario: the machine of the window is the first candidacy of the seed, under the id the window gives it, with a life as long as the window. */
function approvalState(seed: IntroductionSeedName, approval: CandidaciesState, now: number): CandidaciesState {
  const based = rebase(approval, now);
  const first = based.candidacies[0];
  if (first === undefined) {
    throw new Error('the seed of an approval of "Add a machine" has no candidacy: the first one is the machine that joins');
  }
  const candidacies = [{ ...first, id: CANDIDATE.id, createdAt: now - 20, expiresAt: now + 3600, status: 'pending' as const, problems: [] }];
  const state: CandidaciesState = { ...based, candidacies };
  const uuid = first.uuid;
  const planned = uuid === undefined ? undefined : state.distributions[uuid];
  return seed === 'introduction-approve-delivery-failed' && uuid !== undefined && planned !== undefined ? { ...state, distributions: { ...state.distributions, [uuid]: failedDelivery(planned) } } : state;
}

const refuse = (status: number, kind: string, error: string, delayMs: number) => ({ status, body: { status, kind, error, message: error }, delayMs });

/**
 * The routes of one scenario; every call builds a new state (the closure of `create()` of the scenario), so Reset starts again. `clock` returns the epoch seconds of "now".
 * `approval`: the state of the approval (see above); absent, only the routes of the window.
 */
export function introductionRoutes(seed: IntroductionSeedName, clock: () => number, approval?: CandidaciesState): MockRoutes {
  let window = initial(seed, Math.floor(clock()));
  let cands = approval === undefined ? undefined : approvalState(seed, approval, Math.floor(clock()));
  let last = Math.floor(clock());
  // The refusal of the first approval of the scenario where the machine's connection ended (said once).
  let connectionLost = false;

  // The window as of now: expired when its time is past, the candidate arrived when its time is, the state of the approval follows the clock.
  const advance = (now: number): void => {
    if (window.open && window.expiresAt !== undefined && now >= window.expiresAt) {
      window = { ...window, open: false, expiresAt: undefined, closedBecause: 'timeout', candidate: undefined, candidateAt: undefined };
    }
    if (window.open && window.candidate === undefined && window.candidateAt !== undefined && now >= window.candidateAt) {
      window = { ...window, candidate: CANDIDATE, candidateAt: undefined };
    }
    if (window.open && window.candidate !== undefined && window.reconnectAt !== undefined && now >= window.reconnectAt) {
      window = { ...window, candidate: { ...window.candidate, connected: true }, reconnectAt: undefined };
    }
    if (cands !== undefined && now > last) {
      cands = advanceClock(cands, now - last).state;
    }
    last = Math.max(last, now);
  };

  const statusBody = (): Record<string, unknown> => ({
    ok: true,
    open: window.open,
    ...(window.open && window.expiresAt !== undefined ? { expiresAt: window.expiresAt } : {}),
    ...(!window.open && window.closedBecause !== undefined ? { closedBecause: window.closedBecause } : {}),
    ...(window.failures !== undefined ? { failures: window.failures } : {}),
    // Like the daemon, a decided window still names its candidate (with its status).
    ...(window.candidate !== undefined && (window.open || window.closedBecause === 'decided') ? { candidate: window.candidate } : {}),
  });

  const key = (route: string): string => `${route.slice(0, route.indexOf(' '))} ${MODULE_PREFIX}${route.slice(route.indexOf(' ') + 1)}`;
  const windowRoutes: MockRoutes = {
    [key('GET /introduction')]: () => {
      advance(Math.floor(clock()));
      return { status: 200, body: statusBody(), delayMs: READ_MS };
    },
    [key('POST /introduction')]: () => {
      const now = Math.floor(clock());
      advance(now);
      if (window.open) {
        const error = 'a window is already open: close it with "Close window", then open a new one (its PIN was shown once when it opened and cannot be shown again)';
        return { status: 409, body: { status: 409, kind: 'already-open', error, message: error }, delayMs: WRITE_MS };
      }
      const expiresAt = now + WINDOW_SECONDS;
      window = { open: true, expiresAt, closedBecause: undefined, failures: 0, candidateAt: seed === 'introduction-candidate-waiting' ? now + CANDIDATE_AFTER_SECONDS : undefined, candidate: undefined };
      return { status: 200, body: { ok: true, pin: MOCK_PIN, minutes: WINDOW_SECONDS / 60, expiresAt, addresses: ADDRESSES }, delayMs: WRITE_MS };
    },
    [key('POST /introduction/close')]: () => {
      advance(Math.floor(clock()));
      window = { ...window, open: false, expiresAt: undefined, closedBecause: 'closed', candidate: undefined, candidateAt: undefined };
      return { status: 200, body: statusBody(), delayMs: WRITE_MS };
    },
  };
  if (cands === undefined) {
    return windowRoutes;
  }

  const state = (): CandidaciesState => cands as CandidaciesState;
  const first = state().candidacies[0];
  /** The machine of the window as the module lists it (backend introductionApprove.ts `rowOf`): public values only. */
  const row = () => ({
    id: CANDIDATE.id,
    name: CANDIDATE.name,
    hostname: CANDIDATE.hostname,
    observedIp: CANDIDATE.address,
    uuid: first?.uuid,
    identityPublicKey: first?.identityPublicKey,
    random: first?.random,
    code: first?.code,
    rebind: false,
    ...(first?.policyMode === undefined ? {} : { policyMode: first.policyMode }),
    ageText: '20 s',
    expiresAt: first?.expiresAt,
    problems: [] as string[],
    canApprove: true,
    source: 'introduction',
  });
  const waiting = (): boolean => window.open && window.candidate !== undefined && window.candidate.status === 'pending';
  const notListed = (): string => 'the acceptance window of this machine does not list this machine (it left, the window closed or ran out, or the daemon restarted): nothing was imported or approved. Open a new window ("Add a machine") and ask the new machine to run `machine join --via <address>` again';
  const decided = (status: 'approved' | 'rejected'): void => {
    window = { ...window, open: false, expiresAt: undefined, closedBecause: 'decided', candidate: window.candidate === undefined ? undefined : { ...window.candidate, status } };
  };

  // What the signing flow of the page reads and posts: the same state machine as the relay candidacies, reached through the routes of the window.
  const step = <T>(run: (s: CandidaciesState) => Step<T>, delayMs: number) => {
    advance(Math.floor(clock()));
    const out = run(state());
    cands = out.state;
    return { status: out.answer.status, body: out.answer.body, delayMs };
  };

  return {
    ...windowRoutes,
    [key('GET /introduction/candidates')]: () => {
      advance(Math.floor(clock()));
      const rows = waiting() ? [row()] : [];
      return { status: 200, body: { candidates: rows, count: rows.length }, delayMs: READ_MS };
    },
    [key('POST /introduction/candidates/:id/approve')]: (req) => {
      advance(Math.floor(clock()));
      const id = req.params['id'] ?? '';
      if (!waiting() || id !== CANDIDATE.id) {
        return refuse(404, 'not_found', notListed(), WRITE_MS);
      }
      const body = req.body as ApproveRequest;
      // The real route: an approval of a machine this one does not trust yet always carries the import signed by the admin key.
      if (typeof body === 'object' && body !== null && 'adminImport' in body && body.adminImport === null) {
        return refuse(400, 'bad_request', 'an approval of a machine of the acceptance window carries the import of its registration (signed by the admin key), "adminImport" is null here: reload the page and approve again', WRITE_MS);
      }
      const out = approveCandidacy(state(), id, body);
      if (out.answer.status !== 200) {
        return { status: out.answer.status, body: out.answer.body, delayMs: WRITE_MS };
      }
      // The machine is gone when the decision is handed over: nothing was approved, its registration was added here (harmless); it dials in again a few seconds later.
      if (seed === 'introduction-approve-not-connected' && !connectionLost) {
        connectionLost = true;
        const now = Math.floor(clock());
        window = { ...window, candidate: { ...CANDIDATE, connected: false }, reconnectAt: now + CANDIDATE_AFTER_SECONDS };
        return refuse(
          409,
          'not-connected',
          '"mac-m2" is no longer connected (its connection ended): nothing was sent, the window stays open. Ask it to run `machine join --via <address>` again with the same PIN, then approve again. The candidate was NOT approved; its registration was already added to the peers of this machine (harmless, the candidate cannot use it before it is enrolled). Reload the page to see the state of the window and whether the machine is still waiting',
          WRITE_MS,
        );
      }
      cands = out.state;
      decided('approved');
      return { status: 200, body: { ok: true, id, message: `${CANDIDATE.name} approved: it finishes on the new machine once the security codes are compared`, imported: { uuid: first?.uuid, name: CANDIDATE.name } }, delayMs: WRITE_MS };
    },
    [key('POST /introduction/candidates/:id/reject')]: (req) => {
      advance(Math.floor(clock()));
      const id = req.params['id'] ?? '';
      if (!waiting() || id !== CANDIDATE.id) {
        return refuse(404, 'unknown', `no candidate of this window has the id "${id.slice(0, 40)}": run \`machine admin approve\` to list what is waiting`, WRITE_MS);
      }
      decided('rejected');
      const sent = typeof req.body === 'object' && req.body !== null ? (req.body as { name?: unknown }).name : undefined;
      const who = typeof sent === 'string' && sent.length > 0 && sent.length <= 64 ? sent : 'The machine';
      return { status: 200, body: { ok: true, id, message: `${who} rejected: the candidate is told now, and the window is closed` }, delayMs: WRITE_MS };
    },
    [key('GET /admin-key')]: () => step((s) => adminKey(s), READ_MS),
    [key('GET /admin-identity')]: () => step((s) => adminIdentity(s), READ_MS),
    [key('GET /approve-context/:uuid')]: (req) => step((s) => approveContext(s, req.params['uuid'] ?? ''), READ_MS),
    [key('POST /approval-codes')]: (req) => step((s) => keepApprovalCode(s, req.body as ApprovalCodeRequest), READ_MS),
    [key('POST /approve-distribute')]: (req) => step((s) => distribute(s, req.body as DistributeRequest), WRITE_MS),
    // Asked before that retry (MACH-361): a scenario wakes nothing, never the real backend.
    [key('POST /wake')]: () => ({ status: 200, body: { ok: true, woke: false } }),
    [key('POST /delivery-retry')]: (req) => step((s) => retryDelivery(s, req.body), WRITE_MS),
  };
}
