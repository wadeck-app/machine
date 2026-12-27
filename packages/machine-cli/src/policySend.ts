import { adminPolicySignedEntry, describePolicySigned, type PolicyBody, type SignedPolicy } from '@wadeck-app/machine-core';
import { auditSignedPolicy, deliveryFromReport, policySignedReport, type PolicyAuditWriter } from './policyAuditCli.js';
import { adminMachineUuid, distributePolicy, formatForCli, type AdminRelayAccess, type DistributionReport } from './distribute.js';
import { directDeliveryFor } from './directDelivery.js';
import { currentDeliveryWake } from './deliveryWake.js';
import { writeFileAtomic } from './fsutil.js';
import { clearCoveredNotices } from './noticesStore.js';
import { recordInstalled, recordPending } from './policyRecord.js';

// What follows the signature of a policy (`admin allow`, `admin block`, `admin cmd-alias`): the policy is installed here or delivered, and the person reads
// the delivery lines of formatDistribution (one per machine), then at most one more line. Nothing else: the technical facts go to `detail`.

export type PolicyDelivery = 'inbox' | 'direct' | 'installed' | 'file' | 'offline';

export interface SendPolicyInput {
  configDir: string;
  signed: SignedPolicy;
  /** The policy it was edited from (undefined: none on record): the audit line counts what changed against it. */
  previous: PolicyBody | undefined;
  /** Writes the audit line of this signed policy (policyAuditVia): resolves with a warning sentence when it could not. */
  audit: PolicyAuditWriter;
  target: { uuid: string; name: string };
  toSelf: boolean;
  /** Undefined when the target is this machine. */
  access: AdminRelayAccess | undefined;
  adminPrivateKeyPkcs8: Uint8Array;
  now: () => number;
  /** `out.detail`. */
  detail?: ((text: string) => void) | undefined;
  /** Also written here (the signed file, the only delivery without a relay or a reachable target). */
  outFile?: string | undefined;
  /** Where the policy is recorded here: the file `machine admin resend --policy` sends again. */
  recordFile: string;
  /** The last line when the policy is in force now (installed here or taken by the target): what to do next. */
  then?: string | undefined;
  /** One line when the policy is NOT in force on the target yet (a block that is not enforced is a risk). */
  notInForce?: string | undefined;
  /** Replaced by tests. */
  distribute?: typeof distributePolicy;
  install?: () => void;
}

export interface SendPolicyResult {
  delivery: PolicyDelivery;
  failed: boolean;
  /** What goes on the normal output. */
  out: string;
  /** The failure of the delivery, to print on the error output (empty when nothing failed), then the `[warn]` of an audit line that could not be written. */
  err: string;
  /** The audit line of this signed policy could not be written: the policy IS signed and delivered (MACH-149). */
  auditWarning?: string;
}

// Only a policy in force (installed here, or acknowledged by the target over the peer channel) clears the stored notices it now allows: an inbox, offline or
// failed delivery keeps them, the target still refuses those commands. A failure to clean goes to the detail log (the policy is in force, signing did not fail).
function clearNotices(i: SendPolicyInput): void {
  const cleared = clearCoveredNotices(i.configDir, i.signed.body, i.now());
  if (!cleared.ok) {
    i.detail?.(cleared.message);
  } else if (cleared.removed > 0) {
    i.detail?.(`${cleared.removed} stored request notice(s) of "${i.target.name}" are now allowed by the policy and were cleared from the Requests page`);
  }
}

/**
 * Signs nothing: delivers, then leaves the audit line (`admin-policy-signed`, MACH-149) and ONE log line (`detail`). An audit line that cannot be written is a `[warn]` with its
 * cause and Fix in `err` and in `auditWarning`: the policy IS signed and delivered all the same, never reported as a failed delivery.
 */
export async function sendSignedPolicy(i: SendPolicyInput): Promise<SendPolicyResult> {
  // The signed document is PENDING until the target acknowledges it (never the base of an edit before): written before the delivery so that `machine admin resend --policy` can send it again.
  if (!i.toSelf) {
    recordPending(i.configDir, i.signed);
  }
  const { report, ...out } = await deliver(i);
  // No relay access and not this machine: only a file was written, nothing was delivered.
  const distributed: DistributionReport = report ?? { delivered: 0, alreadyThere: 0, failures: [], aborted: false, machines: 1, offline: [{ toUuid: i.target.uuid, toName: i.target.name, kind: 'policy', cause: 'written to a file only, nothing was sent' }] };
  const { delivery, cause } = deliveryFromReport(distributed, { failed: out.failed, toSelf: i.toSelf, errText: out.err });
  // Only an installation here or an acknowledgement by the target makes it the cache (the base of the next edit); queued, offline, handed over or refused stays pending.
  if (delivery === 'installed' || delivery === 'acknowledged') {
    recordInstalled(i.configDir, i.signed);
  }
  const audit = { signed: i.signed, previous: i.previous, target: i.target, delivery, ...(cause !== undefined ? { cause } : {}) };
  // The log line is the one the Activity views show (describePolicySigned), built from the same report as the audit line.
  i.detail?.(describePolicySigned(adminPolicySignedEntry(policySignedReport(audit), new Date(i.now() * 1000).toISOString())));
  const warning = await auditSignedPolicy(audit, i.audit);
  return warning === undefined ? out : { ...out, err: `${out.err}[warn] ${warning}\n`, auditWarning: warning };
}

async function deliver(i: SendPolicyInput): Promise<SendPolicyResult & { report?: DistributionReport }> {
  let delivery: PolicyDelivery = 'file';
  let distributed: DistributionReport | undefined;
  let failed = false;
  let out = '';
  let err = '';
  const then = i.then === undefined ? '' : `${i.then}\n`;
  if (i.outFile !== undefined) {
    writeFileAtomic(i.outFile, `${JSON.stringify(i.signed, null, 2)}\n`, 0o644);
    out += `[ok] signed policy written to ${i.outFile}\n`;
  }
  if (i.toSelf) {
    i.install?.();
    delivery = 'installed';
    clearNotices(i);
    return { delivery, failed, out: `${out}[ok] in force on this machine\n${then}`, err };
  }
  if (i.access !== undefined) {
    delivery = 'inbox';
    const deliver = i.distribute ?? distributePolicy;
    const report = await deliver(i.signed, { client: i.access.client, adminPrivateKeyPkcs8: i.adminPrivateKeyPkcs8, adminUuid: adminMachineUuid(i.configDir), now: i.now, configDir: i.configDir, direct: directDeliveryFor(i.configDir, { now: i.now, wake: currentDeliveryWake() }) });
    distributed = report;
    const retry = `machine admin resend --policy ${i.outFile ?? i.recordFile}`;
    const formatted = formatForCli(report, 'the signed policy', retry, { configDir: i.configDir, detail: i.detail, deny: { denyPolicy: (i.signed.body.deny ?? []).length > 0, machine: i.target.name } });
    failed = formatted.failed;
    out += formatted.out;
    const direct = (report.direct ?? []).some((d) => d.kind === 'policy');
    if (direct) {
      delivery = 'direct';
    } else if ((report.offline ?? []).some((o) => o.kind === 'policy') && !failed) {
      delivery = 'offline';
    }
    if (failed) {
      err += formatted.err;
    }
    // A document handed over an introduction session is installed only once the human there confirms a code: not confirmed yet, nothing is cleared.
    if (delivery === 'direct' && !failed && (report.direct ?? []).some((d) => d.kind === 'policy' && d.handedOver !== true)) {
      clearNotices(i);
    }
    if (!failed && delivery !== 'offline') {
      out += then;
    }
    if (delivery !== 'direct' && i.notInForce !== undefined) {
      out += `${i.notInForce}\n`;
    }
  }
  return { delivery, failed, out, err, ...(distributed !== undefined ? { report: distributed } : {}) };
}
