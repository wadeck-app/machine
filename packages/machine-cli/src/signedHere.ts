import { existsSync, readdirSync } from 'node:fs';
import type { SignedHereRow } from '@wadeck-app/machine-core';
import { deliveryOf, policiesDir, readPendingPolicy, readPolicyRecord } from './policyRecord.js';

// The rows of SIGNED HERE in `machine requests` (allow-flow-ux.md T3): what this machine signed for the other machines, in the words of the page. Cache = Installed; a pending policy is
// Signed (kept by the relay, handed over, no audit line yet) or Not delivered (the audit line says the delivery failed or the machine was offline, with its cause).

const NO_CAUSE = 'the audit line gives no cause';

/** One row per machine this machine signed a policy for, sorted by name. A record that cannot be read throws with the file and the fix (never skipped). */
export function signedHereRows(configDir: string, adminPublicKey: string, nameOf: (uuid: string) => string): SignedHereRow[] {
  const dir = policiesDir(configDir);
  if (!existsSync(dir)) {
    return [];
  }
  const uuids = new Set<string>();
  for (const file of readdirSync(dir)) {
    const m = /^([0-9a-f-]{36})(?:\.pending)?\.json$/.exec(file);
    if (m !== null) {
      uuids.add(m[1] as string);
    }
  }
  const rows: SignedHereRow[] = [];
  for (const uuid of uuids) {
    const installed = readPolicyRecord(configDir, uuid, adminPublicKey);
    const pending = readPendingPolicy(configDir, uuid, adminPublicKey);
    // A pending policy that is not newer than the cache was confirmed or superseded: only the cache counts.
    const waiting = pending !== undefined && (installed === undefined || pending.body.version > installed.body.version) ? pending : undefined;
    if (installed === undefined && waiting === undefined) {
      continue;
    }
    const row: SignedHereRow = { machine: nameOf(uuid) };
    if (installed !== undefined) {
      row.installedVersion = installed.body.version;
    }
    if (waiting !== undefined) {
      const delivery = deliveryOf(configDir, uuid, waiting.body.version);
      row.pendingVersion = waiting.body.version;
      if (delivery?.word === 'failed' || delivery?.word === 'offline') {
        row.pendingState = 'not-delivered';
        row.cause = delivery.cause ?? NO_CAUSE;
      } else {
        row.pendingState = 'signed';
      }
    }
    rows.push(row);
  }
  return rows.sort((a, b) => a.machine.localeCompare(b.machine));
}
