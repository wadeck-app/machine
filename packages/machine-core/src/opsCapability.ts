import { POLICY_OP_LEVEL } from './policyOp.js';
import { isUuid } from './reference.js';

// What THIS machine knows about which targets can hold restriction ops (policy-deltas-candidate.md section 7, decision 49). Capability gate DATA only: the sender
// (package 6) asks `queryOpsCapability` before it sends an op through the inbox, because an old build DELETES an unknown document kind from the relay.
//
// Positive knowledge only: a level is recorded after the target ANSWERED (`op-status`, `policy-read`) or admitted an op. Unknown = not capable. Never inferred from
// the absence of an error. Pure: the file is read and written by the caller.

export const OPS_CAPABILITY_SOURCES = ['op-status', 'policy-read', 'admitted'] as const;
export type OpsCapabilitySource = (typeof OPS_CAPABILITY_SOURCES)[number];

export interface OpsCapabilityEntry {
  /** The op level the target said it admits (`POLICY_OP_LEVEL` of its build); 0: it cannot hold ops. */
  level: number;
  source: OpsCapabilitySource;
  /** Epoch seconds, on THIS machine, when it was learned. */
  at: number;
}
export interface OpsCapabilityRecord {
  v: 1;
  targets: Record<string, OpsCapabilityEntry>;
}

export const emptyOpsCapability = (): OpsCapabilityRecord => ({ v: 1, targets: {} });

/** A newer answer replaces an older one, a lower level too (a downgrade that was seen); an OLDER answer (a late retry) never replaces a newer one. */
export function recordOpsCapability(record: OpsCapabilityRecord, input: { target: string; level: number; source: OpsCapabilitySource; now: number }): OpsCapabilityRecord {
  if (!isUuid(input.target)) throw new Error(`ops capability: "${String(input.target).slice(0, 40)}" is not a machine uuid`);
  if (!Number.isSafeInteger(input.level) || input.level < 0) throw new Error(`ops capability: level must be a non-negative integer (got ${String(input.level)})`);
  const known = record.targets[input.target];
  if (known !== undefined && known.at > input.now) return { v: 1, targets: { ...record.targets } };
  return { v: 1, targets: { ...record.targets, [input.target]: { level: input.level, source: input.source, at: input.now } } };
}

export interface OpsCapabilityQuery {
  capable: boolean;
  known: boolean;
  level?: number;
  at?: number;
  source?: OpsCapabilitySource;
  /** Cause and the next step, for the sender to show when `capable` is false. */
  message: string;
}

export function queryOpsCapability(record: OpsCapabilityRecord, target: string, options: { name: string; need?: number; now?: number }): OpsCapabilityQuery {
  const need = options.need ?? POLICY_OP_LEVEL;
  const name = options.name;
  const entry = record.targets[target];
  if (entry === undefined) {
    return {
      capable: false,
      known: false,
      message: `${name} is not known to support restrictions (nothing recorded on this machine): run \`machine admin policy refresh ${name}\` to ask it; until then a restriction goes as a whole policy built on the last verified copy, never as an increment (an older build would delete it unread)`,
    };
  }
  const base = { known: true, level: entry.level, at: entry.at, source: entry.source };
  if (entry.level === 0) {
    return { ...base, capable: false, message: `${name} cannot hold restrictions (it reported level 0: an older build, or a file system without hard links): a restriction goes as a whole policy; update ${name} with \`machine cli update\`, then \`machine admin policy refresh ${name}\`` };
  }
  if (entry.level < need) {
    return { ...base, capable: false, message: `${name} reported level ${entry.level} but this restriction needs ${need}: update ${name} with \`machine cli update\`, then \`machine admin policy refresh ${name}\`` };
  }
  return { ...base, capable: true, message: `${name} supports restrictions (level ${entry.level}, learned from ${entry.source})` };
}

export type ParsedOpsCapability = { ok: true; record: OpsCapabilityRecord } | { ok: false; message: string };

/** Strict: a hand-edited or damaged record is refused, never half-read. */
export function parseOpsCapability(raw: unknown): ParsedOpsCapability {
  const bad = (why: string): ParsedOpsCapability => ({ ok: false, message: why });
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return bad('not an object');
  const r = raw as Record<string, unknown>;
  if (r['v'] !== 1) return bad(`unsupported version ${String(r['v'])}`);
  for (const key of Object.keys(r)) if (key !== 'v' && key !== 'targets') return bad(`unknown field "${key.slice(0, 40)}"`);
  const targets = r['targets'];
  if (typeof targets !== 'object' || targets === null || Array.isArray(targets)) return bad('targets is not an object');
  const out: Record<string, OpsCapabilityEntry> = {};
  for (const [uuid, value] of Object.entries(targets)) {
    if (!isUuid(uuid)) return bad(`"${uuid.slice(0, 40)}" is not a machine uuid`);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return bad(`entry of ${uuid} is not an object`);
    const e = value as Record<string, unknown>;
    if (Object.keys(e).length !== 3) return bad(`entry of ${uuid} has unexpected fields`);
    if (!Number.isSafeInteger(e['level']) || (e['level'] as number) < 0) return bad(`entry of ${uuid}: bad level`);
    if (typeof e['source'] !== 'string' || !(OPS_CAPABILITY_SOURCES as readonly string[]).includes(e['source'])) return bad(`entry of ${uuid}: bad source`);
    if (!Number.isSafeInteger(e['at']) || (e['at'] as number) < 0) return bad(`entry of ${uuid}: bad time`);
    out[uuid] = { level: e['level'] as number, source: e['source'] as OpsCapabilitySource, at: e['at'] as number };
  }
  return { ok: true, record: { v: 1, targets: out } };
}
