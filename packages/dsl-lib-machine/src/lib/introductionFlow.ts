import type { AllowApi } from './allowFlow.js';
import type { ApproveRow } from './approveFlow.js';

// The acceptance window of this machine, opened from the page (relay-free.md 3.5, decision 179): the daemon owns the window (memory only) and answers a 4-digit PIN ONCE, in the
// answer of the opening. The routes: GET /introduction (read, never a PIN), POST /introduction and POST /introduction/close (sensitive: the app-core PIN). The window grants no
// right and asks no passphrase: the admin signature comes later, on the candidate that shows up. An answer that is not what the daemon promises is an error that names it,
// never an empty state, and never repeats a PIN.

export type IntroductionCloseReason = 'decided' | 'closed' | 'timeout' | 'failure-cap' | 'stopped';
const CLOSE_REASONS: readonly string[] = ['decided', 'closed', 'timeout', 'failure-cap', 'stopped'];

/** The machine that dialled in with the right PIN (daemon `CandidateInfo`): what the page may show before the admin signs. */
export interface IntroductionCandidate {
  id: string;
  name: string;
  hostname: string;
  address: string;
  connected: boolean;
  status: 'pending' | 'approved' | 'rejected';
}

/** What `GET /introduction` and `POST /introduction/close` answer. No PIN, by construction. */
export interface IntroductionStatus {
  open: boolean;
  /** Epoch seconds, only while open. */
  expiresAt?: number;
  closedBecause?: IntroductionCloseReason;
  failures?: number;
  candidate?: IntroductionCandidate;
}

/** What `POST /introduction` answers once: the only place the PIN exists. */
export interface IntroductionOpened {
  pin: string;
  minutes: number;
  /** Epoch seconds. */
  expiresAt: number;
  /** `host:port` where the new machine reaches this one. */
  addresses: string[];
  addressProblem?: string;
}

const bad = (): Error =>
  new Error('the daemon answered the acceptance window with something this page does not understand: the module and the daemon are not the same version, update both (`machine cli update`) and reload the page');

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

function parseCandidate(value: unknown): IntroductionCandidate {
  if (!isObject(value) || !isText(value['id']) || !isText(value['name']) || typeof value['hostname'] !== 'string' || typeof value['address'] !== 'string' || typeof value['connected'] !== 'boolean') {
    throw bad();
  }
  const status = value['status'];
  if (status !== 'pending' && status !== 'approved' && status !== 'rejected') {
    throw bad();
  }
  return { id: value['id'], name: value['name'], hostname: value['hostname'], address: value['address'], connected: value['connected'], status };
}

/** Reads the answer of the opening; throws (without the answer) when it is not what the daemon promises. */
export function parseIntroductionOpened(answer: unknown): IntroductionOpened {
  if (!isObject(answer) || answer['ok'] !== true) {
    throw bad();
  }
  const { pin, minutes, expiresAt, addresses, addressProblem } = answer;
  if (typeof pin !== 'string' || !/^\d{4}$/.test(pin) || typeof minutes !== 'number' || typeof expiresAt !== 'number') {
    throw bad();
  }
  if (!Array.isArray(addresses) || !addresses.every((a) => typeof a === 'string')) {
    throw bad();
  }
  return { pin, minutes, expiresAt, addresses: addresses as string[], ...(isText(addressProblem) ? { addressProblem } : {}) };
}

/** Reads a status answer; only the fields known here are kept (a `pin` is never carried over). */
export function parseIntroductionStatus(answer: unknown): IntroductionStatus {
  if (!isObject(answer) || answer['ok'] !== true || typeof answer['open'] !== 'boolean') {
    throw bad();
  }
  const out: IntroductionStatus = { open: answer['open'] };
  if (answer['open'] && typeof answer['expiresAt'] !== 'number') {
    throw bad();
  }
  if (typeof answer['expiresAt'] === 'number') {
    out.expiresAt = answer['expiresAt'];
  }
  if (answer['closedBecause'] !== undefined) {
    if (typeof answer['closedBecause'] !== 'string' || !CLOSE_REASONS.includes(answer['closedBecause'])) {
      throw bad();
    }
    out.closedBecause = answer['closedBecause'] as IntroductionCloseReason;
  }
  if (typeof answer['failures'] === 'number') {
    out.failures = answer['failures'];
  }
  if (answer['candidate'] !== undefined) {
    out.candidate = parseCandidate(answer['candidate']);
  }
  return out;
}

/** The window as the daemon holds it now (no PIN, and no app-core PIN needed: a read). */
export async function readIntroduction(api: AllowApi): Promise<IntroductionStatus> {
  return parseIntroductionStatus(await api.get('/introduction'));
}

/** Opens the window: the app-core PIN first (the route makes this machine accept a stranger's connection), then the daemon answers the PIN of the window, once. */
export async function openIntroduction(api: AllowApi): Promise<IntroductionOpened> {
  await api.elevate();
  return parseIntroductionOpened(await api.post('/introduction', undefined));
}

/** Closes the window (it only restricts): the app-core PIN first, then the daemon says why it is closed. */
export async function closeIntroduction(api: AllowApi): Promise<IntroductionStatus> {
  await api.elevate();
  return parseIntroductionStatus(await api.post('/introduction/close', undefined));
}

/** The command to type on the new machine: the address is the one the daemon listed. */
export function joinCommand(address: string): string {
  return `machine join --via ${address}`;
}

/** Whole minutes left, rounded up (a window with 10 seconds left says 1), never below 0. */
export function minutesLeft(expiresAt: number, nowSeconds: number): number {
  return Math.max(0, Math.ceil((expiresAt - nowSeconds) / 60));
}

/** Why a window is closed, with what to do next; undefined when no reason is known. */
export function closedSentence(reason: IntroductionCloseReason | undefined): string | undefined {
  switch (reason) {
    case 'failure-cap':
      return 'Closed after 3 wrong PINs. Open a new window to try again.';
    case 'timeout':
      return 'The window expired (15 minutes). Open a new window to add a machine.';
    case 'closed':
      return 'The window was closed. Open a new window to add a machine.';
    case 'decided':
      return 'The window closed after the decision on the machine that joined. Open a new window to add another one.';
    case 'stopped':
      return 'The window closed because the daemon of this machine stopped. Start it again, then open a new window.';
    default:
      return undefined;
  }
}

function parseCandidateRow(value: unknown): ApproveRow {
  if (!isObject(value) || !isText(value['id']) || !isText(value['name']) || typeof value['hostname'] !== 'string' || typeof value['observedIp'] !== 'string' || value['source'] !== 'introduction') {
    throw bad();
  }
  const { problems, uuid, identityPublicKey, random, code, policyMode } = value;
  if (!Array.isArray(problems) || !problems.every((p) => typeof p === 'string')) {
    throw bad();
  }
  const optional = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined);
  return {
    id: value['id'],
    name: value['name'],
    hostname: value['hostname'],
    uuid: optional(uuid),
    observedIp: value['observedIp'],
    identityPublicKey: optional(identityPublicKey),
    random: optional(random),
    code: optional(code),
    rebind: false,
    problems: problems as string[],
    ...(policyMode === 'admin' || policyMode === 'local' ? { policyMode } : {}),
    source: 'introduction',
  };
}

/**
 * The machines of the window as rows to approve (`GET /introduction/candidates`, a plain read of public values): the key and random as the machine sent them, so the page computes the
 * security code itself, and the candidacy code the module recomputed, which the page cross-checks. A window holds one machine at most.
 */
export async function readIntroductionCandidates(api: AllowApi): Promise<ApproveRow[]> {
  const answer = await api.get('/introduction/candidates');
  if (!isObject(answer) || !Array.isArray(answer['candidates'])) {
    throw bad();
  }
  return answer['candidates'].map(parseCandidateRow);
}

/** Rejects the machine of the window (it only restricts, no signature, no passphrase): the app-core PIN first. Resolves with the sentence of the module. */
export async function rejectIntroductionCandidate(api: AllowApi, candidate: { id: string; name: string }): Promise<string> {
  await api.elevate();
  const answer = await api.post(`/introduction/candidates/${encodeURIComponent(candidate.id)}/reject`, { name: candidate.name });
  return isObject(answer) && isText(answer['message']) ? answer['message'] : `${candidate.name} rejected`;
}
