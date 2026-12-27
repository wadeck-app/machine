import { join } from 'node:path';
import { ADMIN_POLICY_DELIVERIES, adminPolicySignedEntry, describePolicySigned, type AdminPolicyDelivery, type AdminPolicySignedReport, type Json } from '@wadeck-app/machine-core';
import { withFileLock } from './fsutil.js';
import { FileAuditLog } from './stores.js';

// The audit line of a policy signed by a COMMAND (`admin allow`, `block`, `allow-set`, `cmd-alias`, `sign-policy`, MACH-149): the same `admin-policy-signed` line the page
// path writes (adminPolicySigned.ts, MACH-143). The audit log belongs to the daemon (it keeps the chain head in memory), so a command sends a REPORT to it, or appends it
// under a lock when none runs (like adminKeyCopyAudit.ts). The report has fixed fields, counts and words: the entry is built by the core from it, so no command text, key,
// signature or passphrase can be put in a line (hard rule 8).

export type PolicyAuditAnswer = { ok: true; /** The one log line of this signed policy. */ line: string } | { ok: false; message: string };

export interface PolicyAuditor {
  /** Validates the report field by field and writes one line. Never throws: the answer says whether the line was written. */
  record(payload: unknown): PolicyAuditAnswer;
}

const REPORT_KEYS = ['via', 'target', 'targetName', 'version', 'baseVersion', 'change', 'delivery', 'cause', 'retry'];
const CHANGE_KEYS = ['added', 'removed', 'denyAdded', 'denyRemoved', 'lifetimes'];
const LIFETIME_KEYS = ['permanent', 'times', 'until', 'timesAndUntil'];

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 1_000_000;
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The refusal of a malformed report (the first problem), or the report itself. */
function checked(payload: unknown): AdminPolicySignedReport | string {
  if (!isObject(payload)) {
    return 'the audit report of a signed policy must be an object';
  }
  const extra = Object.keys(payload).find((k) => !REPORT_KEYS.includes(k));
  if (extra !== undefined) {
    return `the audit report of a signed policy has no field "${extra}": only counts and words can be recorded`;
  }
  if (payload['via'] !== 'cli') {
    return 'the audit report of a signed policy has a missing or unexpected "via" (a command writes "cli")';
  }
  if (!isText(payload['target'], 64)) {
    return 'the audit report of a signed policy has a missing or malformed "target"';
  }
  if (!isText(payload['targetName'], 200)) {
    return 'the audit report of a signed policy has a missing or malformed "targetName"';
  }
  if (!isCount(payload['version'])) {
    return 'the audit report of a signed policy has a missing or malformed "version"';
  }
  if (!isCount(payload['baseVersion'])) {
    return 'the audit report of a signed policy has a missing or malformed "baseVersion"';
  }
  if (typeof payload['delivery'] !== 'string' || !(ADMIN_POLICY_DELIVERIES as readonly string[]).includes(payload['delivery'])) {
    return `the audit report of a signed policy has a missing or unknown "delivery" (one of ${ADMIN_POLICY_DELIVERIES.join(', ')})`;
  }
  if (payload['cause'] !== undefined && typeof payload['cause'] !== 'string') {
    return 'the audit report of a signed policy has a malformed "cause"';
  }
  if (payload['retry'] !== undefined && payload['retry'] !== true) {
    return 'the audit report of a signed policy has a malformed "retry"';
  }
  const change = payload['change'];
  const lifetimes = isObject(change) ? change['lifetimes'] : undefined;
  if (!isObject(change) || Object.keys(change).some((k) => !CHANGE_KEYS.includes(k)) || !isCount(change['added']) || !isCount(change['removed']) || !isCount(change['denyAdded']) || !isCount(change['denyRemoved']) || !isObject(lifetimes) || Object.keys(lifetimes).some((k) => !LIFETIME_KEYS.includes(k)) || !LIFETIME_KEYS.every((k) => isCount(lifetimes[k]))) {
    return 'the audit report of a signed policy has a missing or malformed "change" (the counts added, removed, denyAdded, denyRemoved and the lifetimes)';
  }
  return payload as unknown as AdminPolicySignedReport;
}

export function createPolicyAuditor(deps: { configDir: string; now: () => number; write?: (entry: Record<string, Json>) => void }): PolicyAuditor {
  const write = (entry: Record<string, Json>): void => {
    if (deps.write !== undefined) {
      deps.write(entry);
      return;
    }
    const file = join(deps.configDir, 'audit.log');
    withFileLock(file, () => new FileAuditLog(file).write(entry));
  };
  return {
    record(payload) {
      const report = checked(payload);
      if (typeof report === 'string') {
        return { ok: false, message: `${report}: it was NOT recorded` };
      }
      const entry = adminPolicySignedEntry({ ...report, delivery: report.delivery as AdminPolicyDelivery }, new Date(deps.now() * 1000).toISOString());
      try {
        write(entry);
      } catch (e) {
        return { ok: false, message: `the policy of "${report.targetName}" is signed (version ${report.version}) but the audit log could not take its line: ${(e as Error).message}. Fix the audit log of this machine (disk, permissions): this version is not in the history` };
      }
      return { ok: true, line: `${describePolicySigned(entry)} (${report.target}, edited from v${report.baseVersion})` };
    },
  };
}
