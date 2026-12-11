import { MODULE_PREFIX, type MockRoutes } from './mockRoutes.js';

// The acceptance window of "Add a machine" on mock data (the dev-only scenarios of the Candidacies page): the three routes GET /introduction, POST /introduction and
// POST /introduction/close, answering what the daemon answers (machine-cli introductionService.ts; the page reads both with the same parsers, proved in
// candidaciesIntroductionMock.test.ts). The state is kept in a closure and moved on by the clock of the browser: a window expires as it would for real. The PIN is in the answer of the
// opening only, never in a status. BROWSER-SAFE: no import of another package, no Node API. The PIN is a fixture (a fixed value with a leading zero), not a secret.

export const INTRODUCTION_SEED_NAMES = ['introduction-open', 'introduction-candidate-waiting', 'introduction-open-after-reload', 'introduction-failure-cap', 'introduction-expired'] as const;
export type IntroductionSeedName = (typeof INTRODUCTION_SEED_NAMES)[number];

const READ_MS = 120;
const WRITE_MS = 450;
/** The life of a window, as the daemon (15 minutes at most). */
const WINDOW_SECONDS = 900;
/** The machine of the scenarios dials in this long after the opening. */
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
}

const initial = (seed: IntroductionSeedName, now: number): Window => {
  switch (seed) {
    case 'introduction-failure-cap':
      return { open: false, expiresAt: undefined, closedBecause: 'failure-cap', failures: 3, candidateAt: undefined, candidate: undefined };
    case 'introduction-expired':
      return { open: false, expiresAt: undefined, closedBecause: 'timeout', failures: 0, candidateAt: undefined, candidate: undefined };
    case 'introduction-open-after-reload':
      return { open: true, expiresAt: now + 600, closedBecause: undefined, failures: 1, candidateAt: undefined, candidate: CANDIDATE };
    default:
      return { open: false, expiresAt: undefined, closedBecause: undefined, failures: undefined, candidateAt: undefined, candidate: undefined };
  }
};

/** The routes of one scenario; every call builds a new state (the closure of `create()` of the scenario), so Reset starts again. `clock` returns the epoch seconds of "now". */
export function introductionRoutes(seed: IntroductionSeedName, clock: () => number): MockRoutes {
  let window = initial(seed, Math.floor(clock()));

  // The window as of now: expired when its time is past, the candidate arrived when its time is.
  const advance = (now: number): void => {
    if (window.open && window.expiresAt !== undefined && now >= window.expiresAt) window = { ...window, open: false, expiresAt: undefined, closedBecause: 'timeout', candidate: undefined, candidateAt: undefined };
    if (window.open && window.candidate === undefined && window.candidateAt !== undefined && now >= window.candidateAt) window = { ...window, candidate: CANDIDATE, candidateAt: undefined };
  };

  const statusBody = (): Record<string, unknown> => ({
    ok: true,
    open: window.open,
    ...(window.open && window.expiresAt !== undefined ? { expiresAt: window.expiresAt } : {}),
    ...(!window.open && window.closedBecause !== undefined ? { closedBecause: window.closedBecause } : {}),
    ...(window.failures !== undefined ? { failures: window.failures } : {}),
    ...(window.open && window.candidate !== undefined ? { candidate: window.candidate } : {}),
  });

  const key = (route: string): string => `${route.slice(0, route.indexOf(' '))} ${MODULE_PREFIX}${route.slice(route.indexOf(' ') + 1)}`;
  return {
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
}
