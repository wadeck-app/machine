import { directDeliveryFor } from './directDelivery.js';
import { recordInstalled } from './policyRecord.js';
import { currentDeliveryWake } from './deliveryWake.js';
import { readFileSync } from 'node:fs';
import { isUuid, resolveMachineRef, type SignedPolicy } from '@wadeck-app/machine-core';
import type { Prompt } from './admin.js';
import { asLines, unlockAdminKeyRetry } from './passphraseRetry.js';
import { UnresolvedReferenceError, retryDistribution } from './adminRevoke.js';
import {
  adminMachineIdentity,
  adminMachineUuid,
  adminRelayAccess,
  distributeMachine,
  distributePolicy,
  distributeRevocation,
  formatForCli,
  requireAdminKeyFile,
  type DistributionReport,
  type FormattedDistribution,
  type Sender,
} from './distribute.js';
import { loadNetwork, resolveRevokedMachine } from './network.js';
import type { RelayClient } from './relayClient.js';
import { networkAliasMap } from './aliasesStore.js';

// `machine admin resend <machine>` and `machine admin resend --policy <signed-policy.json>` (distribution.md): send again what an
// approval, a revocation or a policy signature sends the first time. Ids and dates come from stored facts, so it is safe to run again.

export interface DistributeOptions {
  /** A machine reference (trusted peer), or the uuid of a machine revoked here. Absent when `policyFile` is given. */
  reference?: string;
  /** A signed policy file written by `machine admin sign-policy --out`. */
  policyFile?: string;
  prompt: Prompt;
  say: (text: string) => void;
  /** `out.detail`: where the technical facts of the distribution go (the command log). */
  detail?: (text: string) => void;
  /** Epoch seconds. */
  now: () => number;
  client?: RelayClient;
}

export interface DistributeResult {
  what: string;
  report: DistributionReport;
  formatted: FormattedDistribution;
}

function readSignedPolicy(file: string): SignedPolicy {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`the signed policy ${file} does not exist: pass the file written by \`machine admin sign-policy --out\``);
    }
    throw new Error(`the signed policy ${file} cannot be read as JSON (${(e as Error).message})`);
  }
  const o = parsed as { body?: { target?: unknown }; signature?: unknown } | null;
  if (typeof o !== 'object' || o === null || typeof o.body !== 'object' || o.body === null || typeof o.signature !== 'string' || typeof o.body.target !== 'string') {
    throw new Error(`${file} is not a signed policy ({ body, signature }): pass the file written by \`machine admin sign-policy --out\``);
  }
  return o as SignedPolicy;
}

export async function runDistribute(configDir: string, o: DistributeOptions): Promise<DistributeResult> {
  requireAdminKeyFile(configDir);
  // The admin machine is no peer of itself: it has nobody to be distributed to, and saying so is not a failure.
  if (o.policyFile === undefined && o.reference !== undefined) {
    const self = adminMachineIdentity(configDir);
    const wanted = o.reference.toLowerCase();
    if (self !== null && (wanted === self.uuid || wanted === self.name.toLowerCase())) {
      const out = 'this is the admin machine itself: nothing to send (the others learn about it with `machine admin approve`)\n';
      const report: DistributionReport = { delivered: 0, alreadyThere: 0, failures: [], aborted: false, machines: 0 };
      return { what: `machine ${self.uuid}`, report, formatted: { out, err: '', failed: false } };
    }
  }
  // No admin relay token: the documents go straight to the machines that can be dialled, the others are named as offline (relay-free.md section 10).
  const access = adminRelayAccess(configDir, o.client);

  if (o.policyFile !== undefined) {
    const signed = readSignedPolicy(o.policyFile);
    const key = await unlockAdminKeyRetry(configDir, o.prompt, asLines(o.say));
    o.say('Signing...\n');
    const sender: Sender = { client: access.client, adminPrivateKeyPkcs8: key.privateKeyPkcs8, adminUuid: adminMachineUuid(configDir), now: o.now, configDir, direct: directDeliveryFor(configDir, { now: o.now, wake: currentDeliveryWake() }) };
    const report = await distributePolicy(signed, sender);
    const formatted = formatForCli(report, 'the policy', `machine admin resend --policy ${o.policyFile}`, { configDir, detail: o.detail });
    // Acknowledged by the target (not merely handed over or stored): now the cache, the base of the next edit.
    if (!formatted.failed && (report.direct ?? []).some((d) => d.kind === 'policy' && d.handedOver !== true)) {
      recordInstalled(configDir, signed);
    }
    return { what: `policy version ${signed.body.version} for ${signed.body.target}`, report, formatted };
  }

  const reference = o.reference as string;
  const network = loadNetwork(configDir, o.now());
  const aliases = networkAliasMap(configDir);
  const resolved = resolveMachineRef(reference, network.directory.machines(), aliases);
  // A machine revoked here is no longer in the directory: it is found by the name its registration had, or by its uuid.
  const gone = resolved.ok ? undefined : resolveRevokedMachine(configDir, reference, aliases);
  if (gone !== undefined && !gone.ok && gone.reason === 'ambiguous') {
    throw new UnresolvedReferenceError(gone.message);
  }
  const revoked = gone?.ok ? gone.machine : !resolved.ok && isUuid(reference) ? network.revocations.find((r) => r.uuid === reference.toLowerCase()) : undefined;
  if (!resolved.ok && revoked === undefined) {
    throw new UnresolvedReferenceError(`${resolved.message} (distribute takes a machine this one trusts, or a machine revoked here: name or uuid, \`machine status\` lists them)`);
  }
  const key = await unlockAdminKeyRetry(configDir, o.prompt, asLines(o.say));
  o.say('Signing...\n');
  const sender: Sender = { client: access.client, adminPrivateKeyPkcs8: key.privateKeyPkcs8, adminUuid: adminMachineUuid(configDir), now: o.now, configDir, direct: directDeliveryFor(configDir, { now: o.now, wake: currentDeliveryWake() }) };
  if (revoked !== undefined) {
    const report = await distributeRevocation(configDir, revoked.uuid, gone?.ok ? (gone.machine.name ?? revoked.uuid) : revoked.uuid, sender);
    return { what: `the revocation of ${revoked.uuid}`, report, formatted: formatForCli(report, 'the revocation', retryDistribution(revoked.uuid), { configDir, detail: o.detail }) };
  }
  const uuid = (resolved as { ok: true; uuid: string }).uuid;
  const report = await distributeMachine(configDir, uuid, sender);
  return { what: `machine ${uuid}`, report, formatted: formatForCli(report, 'the approval', retryDistribution(uuid), { configDir, detail: o.detail }) };
}
