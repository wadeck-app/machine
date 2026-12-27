// The wire of the local protocol (docs/distribute-protocol.md, contract/distribute-protocol-1.json). contract.test.ts pins these values to the contract file.

/** The protocol this SDK speaks, sent in every request. */
export const PROTOCOL = '1.0.0';

export const PROTOCOL_COMMANDS = ['distributeSubmit', 'distributeWatch'] as const;
export const PROTOCOL_PHASES = ['deciding', 'applying', 'final', 'not-decided', 'failed'] as const;
export const KNOWN_MACHINE_STATES = ['applied', 'refused', 'failed', 'pending-delivered-on-wake', 'unreachable', 'awaiting'] as const;
/** Every `code` of a refused request that errors.ts maps to a class or to the generic DistributeRefusedError. */
export const ACCEPTED_DAEMON_ERROR_CODES = ['protocol-missing', 'protocol-invalid', 'sdk-too-old', 'daemon-too-old', 'starting', 'invalid-request', 'invalid-command', 'command-too-large', 'not-allowed', 'precheck-failed', 'submit-failed', 'unknown-await', 'too-many-watchers'] as const;

export type MachineState = (typeof KNOWN_MACHINE_STATES)[number];
export type Phase = (typeof PROTOCOL_PHASES)[number];

export interface WireMachine {
  machine: string;
  uuid: string;
  state: string;
  code: string;
  reason?: string;
  fix?: string;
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
  daemon: { protocol: string; accepts: string; watchHoldMs: number };
  notChecked?: string[];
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
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isStr = (x: unknown): x is string => typeof x === 'string';

export const isRefusal = (x: unknown): x is WireRefusal => isObject(x) && x['ok'] === false && isStr(x['code']) && isStr(x['message']) && isStr(x['fix']);

export function isSubmit(x: unknown): x is WireSubmit {
  if (!isObject(x) || x['ok'] !== true || !isStr(x['id']) || !isObject(x['daemon'])) {
    return false;
  }
  const d = x['daemon'];
  return isStr(d['protocol']) && isStr(d['accepts']) && typeof d['watchHoldMs'] === 'number' && Number.isFinite(d['watchHoldMs']) && d['watchHoldMs'] > 0;
}

export function isWatch(x: unknown): x is WireWatch {
  if (!isObject(x) || x['ok'] !== true || !isStr(x['id']) || !Number.isSafeInteger(x['revision']) || !isStr(x['phase']) || typeof x['final'] !== 'boolean' || typeof x['complete'] !== 'boolean' || !Array.isArray(x['machines'])) {
    return false;
  }
  return x['machines'].every((m) => isObject(m) && isStr(m['machine']) && isStr(m['uuid']) && isStr(m['state']) && isStr(m['code']) && typeof m['divergent'] === 'boolean');
}
