import { existsSync } from 'node:fs';
import { keyId, mergeRevocations, resolveMachineRef, signRevocation } from '@wadeck-app/machine-core';
import { adminKeyFile, readAdminPin, type Prompt } from './admin.js';
import { asLines, unlockAdminKeyRetry } from './passphraseRetry.js';
import { copyHolder } from './adminKeyCopyLedger.js';
import { adminMachineUuid, adminRelayAccess, distributeRevocation, formatForCli, type DistributionReport, type FormattedDistribution } from './distribute.js';
import { directDeliveryFor } from './directDelivery.js';
import { currentDeliveryWake } from './deliveryWake.js';
import { PromptTimeoutError } from './prompt.js';
import { loadNetwork, registeredSerial, signAndInstallRevocation } from './network.js';
import type { RelayClient } from './relayClient.js';
import { networkAliasMap } from './aliasesStore.js';

// `machine admin revoke` (decision 50): the way out when the final code differs on the new machine. It signs a
// revocation with the admin key, installs it on THIS machine, and (distribution.md) sends it to every other machine through the
// relay, then removes the revoked machine from the relay. Without an admin relay token the others are NOT told, and the
// output says so in one line with the way to do it.

/** The reference names no trusted machine: the CLI maps it to the reference exit code. */
export class UnresolvedReferenceError extends Error {}

export interface RevokeOptions {
  reference: string;
  prompt: Prompt;
  /** Visible question; rejects without a terminal. */
  ask: (label: string) => Promise<string>;
  say: (text: string) => void;
  /** `out.detail`: where the technical facts of the distribution go (the command log). */
  detail?: (text: string) => void;
  /** Epoch seconds. */
  now: () => number;
  /** Tests inject a client; the default uses the admin token of this machine. */
  client?: RelayClient;
  /** Tests only: replaces the delivery of the revocation. */
  distribute?: typeof distributeRevocation;
  /** Adds the cause of each delivery under its machine (`--verbose`, `--json`). */
  verbose?: boolean;
}

export interface RevokeResult {
  uuid: string;
  name: string;
  serial: number;
  /** Absent when this machine has no admin relay token (the others were not told). */
  distribution: { report: DistributionReport; formatted: FormattedDistribution } | undefined;
}

export const retryDistribution = (uuid: string): string => `machine admin resend ${uuid}`;

export interface RevokeIntro {
  name: string;
  uuid: string;
  keyId: string;
  serial: number;
  /** Epoch seconds a copy of the admin key was sent to the machine; absent when none was (nothing is said then). */
  copySentAt?: number | undefined;
}

/** What is said before the question: nothing, except the warning when a copy of the admin key was sent to the machine (uuid, key and serial go to the log). */
export function revokeIntro(i: RevokeIntro): string {
  if (i.copySentAt === undefined) {
    return '';
  }
  const when = new Date(i.copySentAt * 1000).toISOString().slice(0, 16).replace('T', ' ');
  return [`[warn] ${i.name} holds an encrypted copy of the admin key (sent ${when} UTC): revoking does not recall it`, 'Fix: with a passphrase of 20+ random characters nothing more is needed; with a shorter one re-initialize the admin key', ''].join('\n');
}

export const revokeQuestion = (name: string): string => `Revoke ${name}? [y/N] `;

export interface RevokeResultInput {
  name: string;
  /** Every other machine this one trusts, in display order. */
  recipients: Array<{ uuid: string; name: string }>;
  report: DistributionReport;
  retry: string;
  verbose: boolean;
}

/** One block after the passphrase: one line per machine (told now, will be told when it is back, offline, failed); causes only when `verbose`. Failure details go to the error output. */
export function revokeResult(i: RevokeResultInput): string {
  const { report } = i;
  const failed = report.failures.length > 0;
  const lines = [`  ${i.name} revoked.`];
  if (i.recipients.length === 0) {
    lines.push('    no other machine to tell');
  }
  const width = Math.max(0, ...i.recipients.map((r) => r.name.length));
  const inboxed = report.delivered + report.alreadyThere > 0;
  let anyOffline = false;
  for (const r of i.recipients) {
    const direct = (report.direct ?? []).filter((d) => d.toUuid === r.uuid);
    const fallback = (report.fallbacks ?? []).find((f) => f.toUuid === r.uuid);
    const offline = (report.offline ?? []).find((o) => o.toUuid === r.uuid);
    let status: string;
    let detail = '';
    if (report.failures.some((f) => f.toUuid === r.uuid)) {
      status = 'not told: failed (details below)';
    } else if (offline !== undefined) {
      anyOffline = true;
      status = 'offline, not told yet';
      detail = offline.cause;
    } else if (direct.length > 0) {
      status = 'told now';
      const outcomes = [...new Set(direct.map((d) => d.outcome))].join(' and ');
      detail = `directly, ${outcomes}, ${(direct.reduce((s, d) => s + d.ms, 0) / 1000).toFixed(1)} s`;
    } else if (fallback !== undefined || inboxed) {
      status = 'will be told when it is back';
      detail = fallback === undefined ? 'stored in the relay inbox' : `stored in the relay inbox; direct: ${fallback.cause}`;
    } else {
      status = 'not told: see below';
    }
    lines.push(`    ${r.name.padEnd(width)}    ${status}${i.verbose && detail !== '' ? ` (${detail})` : ''}`);
  }
  if (anyOffline) {
    lines.push('', `  Run \`${i.retry}\` when the offline machines are back (safe to run again).`);
  }
  const old = [...new Set((report.fallbacks ?? []).filter((f) => f.code === 'peer-too-old').map((f) => f.toName))];
  if (old.length > 0) {
    lines.push('', `  [info] ${old.join(', ')} ${old.length === 1 ? 'runs' : 'run'} an older build and drops what it cannot read: run \`machine cli update\` there, then \`${i.retry}\`.`);
  }
  // With a failure the warnings ride the error output (formatForCli), so they are not printed twice.
  if (!failed && (report.warnings ?? []).length > 0) {
    lines.push('', ...(report.warnings ?? []).map((w) => `  [warn] ${w}`));
  }
  return `${lines.join('\n')}\n`;
}

export async function runRevoke(configDir: string, o: RevokeOptions): Promise<RevokeResult> {
  if (!existsSync(adminKeyFile(configDir))) {
    throw new Error(`this machine has no admin key (${adminKeyFile(configDir)} does not exist): run \`machine admin init\` here, or run this command on the machine that holds the admin key`);
  }
  const pin = readAdminPin(configDir);
  const network = loadNetwork(configDir, o.now());
  const resolved = resolveMachineRef(o.reference, network.directory.machines(), networkAliasMap(configDir));
  if (!resolved.ok) {
    throw new UnresolvedReferenceError(`${resolved.message} (only machines this machine currently trusts can be revoked)`);
  }
  const peer = network.directory.find(resolved.uuid);
  const serial = registeredSerial(configDir, resolved.uuid);
  if (peer === undefined || serial === undefined) {
    throw new Error(`cannot find the registration of ${resolved.uuid} in this machine's peer list: nothing was revoked`);
  }

  // A copy cannot be recalled (admin-key-distribution.md section 4): the screen says so BEFORE the question, only when one was sent.
  const held = copyHolder(configDir, peer.peerId);
  const intro = revokeIntro({ name: peer.name, uuid: peer.peerId, keyId: keyId(peer.identityPublicKey), serial, copySentAt: held?.at });
  if (intro !== '') {
    o.say(intro);
  }
  o.detail?.(`revoke ${peer.name}: uuid ${peer.peerId}, key ${keyId(peer.identityPublicKey)}, serial ${serial}`);
  const recipients = network.directory.machines().filter((m) => m.uuid !== peer.peerId).map((m) => ({ uuid: m.uuid, name: m.name }));

  let answer: string;
  try {
    answer = await o.ask(revokeQuestion(peer.name));
  } catch (e) {
    if (e instanceof PromptTimeoutError) {
      throw e;
    }
    throw new Error(`no terminal to confirm the revocation of "${peer.name}": run \`machine admin revoke ${o.reference}\` in a terminal window. Nothing was signed`);
  }
  if (!/^\s*(y|yes)\s*$/i.test(answer)) {
    throw new Error('not revoked: the revocation was not confirmed. Nothing was signed');
  }

  const pair = await unlockAdminKeyRetry(configDir, o.prompt, asLines(o.say));
  o.say('Signing...\n');
  // The union of what is installed AT THIS MOMENT (read inside the lock, after the prompt: an install that landed meanwhile is part of it), with a
  // version strictly above the held ones, signed and installed in one locked step.
  signAndInstallRevocation(configDir, ({ entries, version }) =>
    signRevocation({ v: 1, adminKeyId: pin.adminKeyId, issuedAt: Math.max(o.now(), version + 1), entries: mergeRevocations(entries, [{ uuid: peer.peerId, serial }]) }, pair.privateKeyPkcs8),
  );

  // The revocation stands whatever happens next: distribution failures are reported, never undone.
  // No admin relay token: the revocation goes straight to the machines that can be dialled, the others are named as offline (relay-free.md section 10).
  const access = adminRelayAccess(configDir, o.client);
  let report: DistributionReport;
  let formatted: FormattedDistribution;
  try {
    report = await (o.distribute ?? distributeRevocation)(configDir, peer.peerId, peer.name, { client: access.client, adminPrivateKeyPkcs8: pair.privateKeyPkcs8, adminUuid: adminMachineUuid(configDir), now: o.now, configDir, direct: directDeliveryFor(configDir, { now: o.now, wake: currentDeliveryWake() }) });
    formatted = formatForCli(report, 'the revocation', retryDistribution(peer.peerId), { configDir, detail: o.detail });
  } catch (e) {
    report = { delivered: 0, alreadyThere: 0, failures: [{ toUuid: peer.peerId, toName: peer.name, kind: 'machine', id: undefined, message: (e as Error).message }], aborted: false, machines: 0 };
    formatted = formatForCli(report, 'the revocation', retryDistribution(peer.peerId), { configDir, detail: o.detail });
  }
  o.say(`\n${revokeResult({ name: peer.name, recipients, report, retry: retryDistribution(peer.peerId), verbose: o.verbose === true })}`);
  return { uuid: peer.peerId, name: peer.name, serial, distribution: { report, formatted } };
}
