import type { Json } from './canonical.js';
import { entryKey, type PolicyBody, type PolicyEntry } from './policy.js';
import { printable } from './requests.js';

// A policy signed from the Requests/Allowed PAGE leaves ONE line in the audit log of the machine that holds the admin key (MACH-143): which machine, which version, how
// many entries came and went, what kind of lifetime the new ones have, and what became of the delivery. Without it only the last policy per machine survives in
// `policies/`, and the history of the versions cannot be rebuilt. Pure: the summary of a change, the entry and its one line of text. Never a command, a passphrase, a key,
// a signature or a document: the report has no field that could hold one (the entries are counted, not quoted).

export const ADMIN_POLICY_DELIVERIES = ['installed', 'acknowledged', 'handed-over', 'inbox', 'offline', 'failed'] as const;
/**
 * installed: on this machine; acknowledged: the target confirmed the installation over the peer channel; handed-over: given to the target over an introduction session
 * (installed once the human there confirms a code); inbox: stored in the relay inbox, the target installs it at its next poll; offline: signed and recorded, the target
 * could not be dialled and there is no relay; failed: signed and recorded here, but nothing took it (the cause says why).
 */
export type AdminPolicyDelivery = (typeof ADMIN_POLICY_DELIVERIES)[number];

export interface PolicySignedChange {
  added: number;
  removed: number;
  denyAdded: number;
  denyRemoved: number;
  /** The lifetime kind of each ADDED entry. */
  lifetimes: { permanent: number; times: number; until: number; timesAndUntil: number };
}

const MAX_NAME = 100;
const MAX_CAUSE = 300;

/** Every entry of every list, one key per scope and per entry as signed (limits included: a changed limit is another entry for the call counters). */
function keyed(body: PolicyBody | undefined): Map<string, PolicyEntry> {
  const out = new Map<string, PolicyEntry>();
  if (body === undefined) {
    return out;
  }
  const lists: [string, PolicyEntry[]][] = [['default', body.defaults], ...Object.entries(body.peers)];
  for (const [scope, list] of lists) {
    list.forEach((e, i) => out.set(`${entryKey(scope, e)}#${list.slice(0, i).filter((o) => entryKey(scope, o) === entryKey(scope, e)).length}`, e));
  }
  return out;
}

const denyKeys = (body: PolicyBody | undefined): Set<string> => new Set((body?.deny ?? []).map((d) => `${d.shell}\u0000${d.template !== undefined ? `t:${d.template}` : `c:${d.command}`}`));

/** What the next policy changed against the one it was edited from (`undefined`: none on record, everything is new). */
export function summarizePolicyChange(previous: PolicyBody | undefined, next: PolicyBody): PolicySignedChange {
  const before = keyed(previous);
  const after = keyed(next);
  const lifetimes = { permanent: 0, times: 0, until: 0, timesAndUntil: 0 };
  let added = 0;
  for (const [key, e] of after) {
    if (before.has(key)) {
      continue;
    }
    added += 1;
    const times = e.limits?.maxCalls !== undefined;
    const until = e.limits?.expiresAt !== undefined;
    if (times && until) {
      lifetimes.timesAndUntil += 1;
    } else if (times) {
      lifetimes.times += 1;
    } else if (until) {
      lifetimes.until += 1;
    } else {
      lifetimes.permanent += 1;
    }
  }
  const removed = [...before.keys()].filter((k) => !after.has(k)).length;
  const denyBefore = denyKeys(previous);
  const denyAfter = denyKeys(next);
  return {
    added,
    removed,
    denyAdded: [...denyAfter].filter((k) => !denyBefore.has(k)).length,
    denyRemoved: [...denyBefore].filter((k) => !denyAfter.has(k)).length,
    lifetimes,
  };
}

const LIFETIME_LABELS: [keyof PolicySignedChange['lifetimes'], string][] = [
  ['permanent', 'permanent'],
  ['times', 'times'],
  ['until', 'until'],
  ['timesAndUntil', 'times and until'],
];

function lifetimeText(l: PolicySignedChange['lifetimes']): string {
  return LIFETIME_LABELS.filter(([k]) => l[k] > 0).map(([k, label]) => `${label} ${l[k]}`).join(', ');
}

export interface AdminPolicySignedReport {
  /** Where the policy was signed: the Requests/Allowed page, or a command of the CLI (admin allow, block, allow-set, cmd-alias, sign-policy). */
  via: 'page' | 'cli';
  /** uuid of the machine the policy is written for. */
  target: string;
  targetName: string;
  version: number;
  baseVersion: number;
  change: PolicySignedChange;
  delivery: AdminPolicyDelivery;
  /** Why a delivery went offline or failed (or why the target was not reached directly). Plain text of the refusal. */
  cause?: string;
  /** The very policy already on record was sent again (a retry), not a new edit. */
  retry?: true;
}

/** The audit entry of a signed policy. Texts are one printable ASCII line, bounded (a control or bidi character becomes `?`). */
export function adminPolicySignedEntry(report: AdminPolicySignedReport, ts: string): Record<string, Json> {
  const { change } = report;
  const lifetimes = change.added > 0 ? lifetimeText(change.lifetimes) : '';
  return {
    ts,
    event: 'admin-policy-signed',
    via: report.via,
    target: report.target,
    targetName: printable(report.targetName, MAX_NAME),
    version: report.version,
    baseVersion: report.baseVersion,
    added: change.added,
    removed: change.removed,
    ...(change.denyAdded > 0 ? { denyAdded: change.denyAdded } : {}),
    ...(change.denyRemoved > 0 ? { denyRemoved: change.denyRemoved } : {}),
    ...(lifetimes === '' ? {} : { lifetimes }),
    delivery: report.delivery,
    ...(report.cause === undefined ? {} : { cause: printable(report.cause.replace(/\s+/g, ' ').trim(), MAX_CAUSE - 3) }),
    ...(report.retry === true ? { retry: true } : {}),
  };
}

const DELIVERY_TEXT: Record<AdminPolicyDelivery, string> = {
  installed: 'installed on this machine',
  acknowledged: 'acknowledged by the target',
  'handed-over': 'handed over (installed once the target confirms the code)',
  inbox: 'stored in the relay inbox',
  offline: 'not delivered, the target is offline',
  failed: 'delivery failed',
};

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const word = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.length > 0 ? printable(v, max) : undefined);

/** `Policy v213 signed from the page for thinkcentre: +2 -1 (permanent 1); acknowledged by the target`: the one line of the activity views, from a line of the log (possibly edited by hand). */
export function describePolicySigned(entry: Record<string, unknown>): string {
  const delivery = entry['delivery'];
  const known = typeof delivery === 'string' && (ADMIN_POLICY_DELIVERIES as readonly string[]).includes(delivery) ? (delivery as AdminPolicyDelivery) : undefined;
  const deliveryText = known === undefined ? `delivery ${word(delivery, 20) ?? 'unknown'}` : DELIVERY_TEXT[known];
  const cause = word(entry['cause'], MAX_CAUSE);
  const lifetimes = word(entry['lifetimes'], 80);
  const deny = num(entry['denyAdded']) > 0 || num(entry['denyRemoved']) > 0 ? `, blocked +${num(entry['denyAdded'])} -${num(entry['denyRemoved'])}` : '';
  const retry = entry['retry'] === true ? ' (sent again)' : '';
  return `Policy v${num(entry['version'])} signed from the ${word(entry['via'], 10) ?? 'page'} for ${word(entry['targetName'], MAX_NAME) ?? 'a machine'}: +${num(entry['added'])} -${num(entry['removed'])}${lifetimes === undefined ? '' : ` (${lifetimes})`}${deny}; ${deliveryText}${cause === undefined ? '' : `: ${cause}`}${retry}`;
}
