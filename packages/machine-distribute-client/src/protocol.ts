// The wire of the local protocol (docs/distribute-protocol.md, contract/distribute-protocol-1.json). contract.test.ts pins these values to the contract file.

/** The protocol this SDK speaks, sent in every request. */
export const PROTOCOL = '1.1.0';

export const PROTOCOL_COMMANDS = ['distributeSubmit', 'distributeWatch', 'distributeRelease', 'actorStatus', 'blobStatus'] as const;
export const PROTOCOL_PHASES = ['deciding', 'applying', 'final', 'not-decided', 'failed'] as const;
export const KNOWN_MACHINE_STATES = ['applied', 'refused', 'failed', 'ignored', 'blocked', 'unavailable', 'pending-delivered-on-wake', 'unreachable', 'awaiting'] as const;
/** Every `code` of a refused request that errors.ts maps to a class or to the generic DistributeRefusedError. */
export const ACCEPTED_DAEMON_ERROR_CODES = ['protocol-missing', 'protocol-invalid', 'sdk-too-old', 'daemon-too-old', 'starting', 'invalid-request', 'invalid-command', 'command-too-large', 'not-allowed', 'precheck-failed', 'submit-failed', 'unknown-await', 'too-many-watchers', 'attachments-need-actor', 'attachment-invalid', 'attachments-too-large', 'attachment-store-full', 'attachments-unsupported'] as const;

export type MachineState = (typeof KNOWN_MACHINE_STATES)[number];
export type Phase = (typeof PROTOCOL_PHASES)[number];

export interface WireMachine {
  machine: string;
  uuid: string;
  state: string;
  code: string;
  reason?: string;
  fix?: string;
  blockedOn?: string;
  exit?: number;
  divergent: boolean;
  divergentSince?: number;
  startedAt?: string;
  durationMs?: number;
}

export interface WireRefusal {
  ok: false;
  code: string;
  message: string;
  fix: string;
}

export interface WireSubmit {
  ok: true;
  id: string;
  daemon: { protocol: string; accepts: string };
  notChecked?: string[];
  warnings?: string[];
}

export interface WireWatch {
  ok: true;
  id: string;
  revision: number;
  phase: string;
  final: boolean;
  complete: boolean;
  index?: number;
  reason?: string;
  machines: WireMachine[];
  error?: { code: string; message: string; fix: string };
  self?: string;
}

/** The queue of one actor on this machine (`actorStatus`). */
export interface ActorQueueStatus {
  actor: string;
  /** The child process of the actor runs. */
  running: boolean;
  /** Messages in the queue, the head included. */
  queued: number;
  head?: { id: string; attempts: number };
  /** `queued`, `delivering`, `unavailable` or `blocked`; a newer daemon may send others. */
  phase?: string;
  block?: { code: string; reason: string };
  unavailableReason?: string;
  /** The queue file cannot be used: nothing else is known. */
  error?: string;
}

export type WireActorStatus = { ok: true; actors: ActorQueueStatus[] } | { ok: false; message: string };

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isStr = (x: unknown): x is string => typeof x === 'string';

export const isRefusal = (x: unknown): x is WireRefusal => isObject(x) && x['ok'] === false && isStr(x['code']) && isStr(x['message']) && isStr(x['fix']);

/** `blobStatus`: the SDK only needs to know that the daemon has an attachment store. */
export const isBlobStatus = (x: unknown): x is { ok: true } | { ok: false; message: string } => isObject(x) && (x['ok'] === true ? Number.isSafeInteger(x['maxBytes']) : x['ok'] === false && isStr(x['message']));

export function isActorStatus(x: unknown): x is WireActorStatus {
  if (!isObject(x)) {
    return false;
  }
  if (x['ok'] === false) {
    return isStr(x['message']);
  }
  return x['ok'] === true && Array.isArray(x['actors']) && x['actors'].every((a) => isObject(a) && isStr(a['actor']) && typeof a['running'] === 'boolean' && typeof a['queued'] === 'number');
}

export function isSubmit(x: unknown): x is WireSubmit {
  if (!isObject(x) || x['ok'] !== true || !isStr(x['id']) || !isObject(x['daemon'])) {
    return false;
  }
  const d = x['daemon'];
  const w = x['warnings'];
  return isStr(d['protocol']) && isStr(d['accepts']) && (w === undefined || (Array.isArray(w) && w.every(isStr)));
}

export function isWatch(x: unknown): x is WireWatch {
  if (!isObject(x) || x['ok'] !== true || !isStr(x['id']) || !Number.isSafeInteger(x['revision']) || !isStr(x['phase']) || typeof x['final'] !== 'boolean' || typeof x['complete'] !== 'boolean' || !Array.isArray(x['machines'])) {
    return false;
  }
  return x['machines'].every((m) => isObject(m) && isStr(m['machine']) && isStr(m['uuid']) && isStr(m['state']) && isStr(m['code']) && typeof m['divergent'] === 'boolean');
}
