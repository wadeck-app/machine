import type { SignedPolicy } from '@wadeck-app/machine-core';
import { adminMachineUuid, distributePolicy, formatForCli, type AdminRelayAccess } from './distribute.js';
import { directDeliveryFor } from './directDelivery.js';
import { writeFileAtomic } from './fsutil.js';

// What follows the signature of a policy (`admin allow`, `admin block`, `admin cmd-alias`): the policy is installed here or delivered, and the person reads
// the delivery lines of formatDistribution (one per machine), then at most one more line. Nothing else: the technical facts go to `detail`.

export type PolicyDelivery = 'inbox' | 'direct' | 'installed' | 'file' | 'offline';

export interface SendPolicyInput {
  configDir: string;
  signed: SignedPolicy;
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
  /** Where the policy is recorded here: the file `machine admin distribute --policy` sends again. */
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
  /** The failure of the delivery, to print on the error output (empty when nothing failed). */
  err: string;
}

export async function sendSignedPolicy(i: SendPolicyInput): Promise<SendPolicyResult> {
  let delivery: PolicyDelivery = 'file';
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
    return { delivery, failed, out: `${out}[ok] in force on this machine\n${then}`, err };
  }
  if (i.access !== undefined) {
    delivery = 'inbox';
    const deliver = i.distribute ?? distributePolicy;
    const report = await deliver(i.signed, { client: i.access.client, adminPrivateKeyPkcs8: i.adminPrivateKeyPkcs8, adminUuid: adminMachineUuid(i.configDir), now: i.now, configDir: i.configDir, direct: directDeliveryFor(i.configDir, { now: i.now }) });
    const retry = `machine admin distribute --policy ${i.outFile ?? i.recordFile}`;
    const formatted = formatForCli(report, 'the signed policy', retry, { configDir: i.configDir, detail: i.detail, deny: { denyPolicy: (i.signed.body.deny ?? []).length > 0, machine: i.target.name } });
    failed = formatted.failed;
    out += formatted.out;
    const direct = (report.direct ?? []).some((d) => d.kind === 'policy');
    if (direct) delivery = 'direct';
    else if ((report.offline ?? []).some((o) => o.kind === 'policy') && !failed) delivery = 'offline';
    if (failed) err += formatted.err;
    if (!failed && delivery !== 'offline') out += then;
    if (delivery !== 'direct' && i.notInForce !== undefined) out += `${i.notInForce}\n`;
  }
  return { delivery, failed, out, err };
}
