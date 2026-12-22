import {
  ADMIN_KEY_COPY_LIFETIME_SECONDS,
  adminKeyCopyDocumentId,
  buildAdminKeyCopyDocument,
  checkSharedPassphrase,
  resolveMachineRef,
  sharedCopyProblem,
  SHARED_COPY_ITERATIONS,
  type Json,
} from '@wadeck-app/machine-core';
import { readAdminPin, type Prompt } from './admin.js';
import { asLines, unlockAdminKeyRetry } from './passphraseRetry.js';
import { adminKeyFileForApproval } from './adminKeyCopy.js';
import { copyHolder, recordCopySent } from './adminKeyCopyLedger.js';
import { networkAliasMap } from './aliasesStore.js';
import { UnresolvedReferenceError } from './adminRevoke.js';
import { directDeliveryFor } from './directDelivery.js';
import {
  adminMachineIdentity,
  adminRelayAccess,
  emptyReport,
  formatForCli,
  put,
  requireAdminKeyFile,
  type DistributionReport,
  type FormattedDistribution,
} from './distribute.js';
import { loadNetwork, trustedRegistrations } from './network.js';
import { PromptTimeoutError } from './prompt.js';
import type { RelayClient } from './relayClient.js';

// `machine admin share-key --to <machines>` (decision 177, D-keycopy-all-machines): the machine that holds the encrypted admin key sends it to machines that are
// ALREADY enrolled, as an `admin-key-copy` document signed by the admin key and sealed to the addressee, by the same delivery as every document (direct to the peer
// first, relay inbox otherwise). Delivery is always explicit: machines are named, there is no --all, each one is confirmed by name. The receiving machine keeps the
// copy PENDING until a human accepts it (`machine admin key accept`). The passphrase is typed once, signs the documents and is never sent.

export interface ShareKeyOptions {
  /** The machines named with --to (name, alias, uuid or unique uuid prefix). */
  references: string[];
  /** Send again to a machine that is already recorded as holding a copy (it was rejected, lost, or its machine was reinstalled). */
  resend: boolean;
  prompt: Prompt;
  /** Visible question; rejects without a terminal. */
  ask: (label: string) => Promise<string>;
  say: (text: string) => void;
  /** `out.detail`: where the technical facts of the distribution go (the command log). */
  detail?: (text: string) => void;
  /** Epoch seconds. */
  now: () => number;
  /** Writes one audit line (ids only). Resolves with a sentence when it could NOT be written. */
  audit: (entry: Record<string, Json>) => Promise<string | undefined>;
  /** Tests inject a relay client; the default uses the admin token of this machine. */
  client?: RelayClient;
  /** The KDF iterations a file needs before it may be copied (default `SHARED_COPY_ITERATIONS`). Tests lower it so they do not pay the cost of the real target. */
  minIterations?: number;
}

export interface ShareKeyResult {
  sent: Array<{ uuid: string; name: string; id: string }>;
  /** The machines the person did not confirm: nothing was sent to them. */
  declined: string[];
  distribution: { report: DistributionReport; formatted: FormattedDistribution };
}

const printable = (text: string): string => text.replace(/[^\x20-\x7e]/g, '?');
const iso = (seconds: number): string => new Date(seconds * 1000).toISOString();

export const retryShareKey = (names: string[]): string => `machine admin share-key --to ${names.join(',')}`;

export async function runShareKey(configDir: string, o: ShareKeyOptions): Promise<ShareKeyResult> {
  if (o.references.length === 0) {
    throw new Error('name the machines to send the copy to with --to: `machine admin share-key --to <machine>[,<machine>...]` (there is no --all: every copy is sent on purpose)');
  }
  requireAdminKeyFile(configDir);
  const pin = readAdminPin(configDir);
  // The file of THIS machine, checked as a receiver would check it: a damaged or foreign file is never sent.
  const file = adminKeyFileForApproval(configDir, pin);
  if (file === undefined) throw new Error('this machine has no encrypted admin key: nothing to send');
  const minimum = o.minIterations ?? SHARED_COPY_ITERATIONS;
  const weak = sharedCopyProblem(file, minimum);
  if (weak !== undefined) throw new Error(`${weak}. Nothing was signed or sent`);

  const network = loadNetwork(configDir, o.now());
  const self = adminMachineIdentity(configDir);
  const aliases = networkAliasMap(configDir);
  const machines = network.directory.machines();
  const targets: Array<{ uuid: string; name: string }> = [];
  for (const reference of o.references) {
    const resolved = resolveMachineRef(reference, machines, aliases);
    if (!resolved.ok) {
      if (self !== null && (reference.toLowerCase() === self.name || reference.toLowerCase() === self.uuid)) throw new Error(`"${printable(reference)}" is this machine: it holds the file already. Name another machine`);
      throw new UnresolvedReferenceError(`${resolved.message} (only machines this machine trusts can receive a copy: see \`machine list\`)`);
    }
    const found = machines.find((m) => m.uuid === resolved.uuid);
    if (found === undefined) throw new Error(`cannot find the registration of ${resolved.uuid} in this machine's peer list: nothing was sent`);
    if (targets.some((t) => t.uuid === found.uuid)) throw new Error(`"${found.name}" is named twice in --to: name each machine once. Nothing was signed or sent`);
    targets.push({ uuid: found.uuid, name: found.name });
  }
  // A copy cannot be recalled: a machine that already received one is not sent a second by accident.
  for (const target of targets) {
    const held = copyHolder(configDir, target.uuid);
    if (held !== undefined && !o.resend) {
      throw new Error(
        `"${printable(target.name)}" already received a copy of the admin key (sent ${iso(held.at)} via ${held.via === 'approval' ? 'its approval' : 'share-key'}): nothing was sent. A copy cannot be taken back; if it was rejected, lost or the machine was reinstalled, send it again with --resend: ${retryShareKey(o.references)} --resend`,
      );
    }
  }
  // No admin relay token: the copy goes straight to a machine that can be dialled; one that cannot is named as offline and NOT recorded as sent (relay-free.md section 10).
  const access = adminRelayAccess(configDir, o.client);

  // One warning line (what the copy allows, and that it cannot be taken back); the file, its KDF and the pending rule are facts for the log.
  o.say(`Admin key copy for ${targets.map((t) => printable(t.name)).join(', ')}: with its passphrase the file can sign for the whole network; a copy cannot be taken back\n`);
  o.detail?.(`copy of the admin key ${pin.adminKeyId} to ${targets.map((t) => `${printable(t.name)} (${t.uuid})`).join(', ')}: the file of this machine as it is, protected by its passphrase (${file.kdf.iterations} KDF iterations); each machine keeps it PENDING until its owner runs \`machine admin key accept\``);
  const confirmed: Array<{ uuid: string; name: string }> = [];
  const declined: string[] = [];
  for (const target of targets) {
    let answer: string;
    try {
      answer = await o.ask(`Send an encrypted copy of the admin key to "${printable(target.name)}" (${target.uuid})? [y/N] `);
    } catch (e) {
      if (e instanceof PromptTimeoutError) throw e;
      throw new Error(`no terminal to confirm the copy for "${printable(target.name)}": run \`${retryShareKey(o.references)}\` in a terminal window. Nothing was signed or sent`);
    }
    if (/^\s*(y|yes)\s*$/i.test(answer)) confirmed.push(target);
    else {
      declined.push(target.name);
      o.say(`"${printable(target.name)}" was not confirmed: nothing was sent to it\n`);
    }
  }
  if (confirmed.length === 0) throw new Error('nothing was sent: no machine was confirmed. Nothing was signed');

  // The passphrase is typed once (again after a typo): never sent, only checked for strength below.
  let typed = '';
  const key = await unlockAdminKeyRetry(
    configDir,
    async (label) => {
      typed = await o.prompt(label);
      return typed;
    },
    asLines(o.say),
  );
  o.say('Signing...\n');
  try {
    const strong = checkSharedPassphrase(typed);
    if (!strong.ok) {
      throw new Error(`${strong.message}. Run \`machine admin key reencrypt\` first, then share again. Nothing was signed or sent`);
    }
    typed = '';
    const registrations = trustedRegistrations(configDir, o.now());
    const report = emptyReport();
    report.machines = confirmed.length;
    const sender = { client: access.client, adminUuid: self?.uuid ?? null, now: o.now, configDir, direct: directDeliveryFor(configDir, { now: o.now }) };
    const issuedAt = o.now();
    const attempted: Array<{ uuid: string; name: string }> = [];
    for (const target of confirmed) {
      attempted.push(target);
      const registration = registrations.find((r) => r.body.uuid === target.uuid);
      const goOn = await put(sender, report, target, 'admin-key-copy', () => {
        if (registration === undefined) throw new Error(`this machine does not trust the registration of "${target.name}" any more: enroll it again, then share`);
        return buildAdminKeyCopyDocument(
          { to: target.uuid, from: self?.uuid ?? null, file, issuedAt, expiresAt: issuedAt + ADMIN_KEY_COPY_LIFETIME_SECONDS, recipientIdentityPublicKey: registration.body.identityPublicKey },
          key.privateKeyPkcs8,
        );
      });
      if (!goOn) break;
    }
    // Recorded only for a machine whose document was attempted and reached it (or the relay inbox): not after a failure, not for one that was offline (no relay: nothing holds the copy), and not for the ones after an abort.
    const failed = new Set([...report.failures.map((f) => f.toUuid), ...(report.offline ?? []).map((x) => x.toUuid)]);
    const delivered = attempted.filter((t) => !failed.has(t.uuid));
    const sent: ShareKeyResult['sent'] = [];
    for (const target of delivered) {
      const id = adminKeyCopyDocumentId(target.uuid, file);
      recordCopySent(configDir, { uuid: target.uuid, name: target.name, adminKeyId: pin.adminKeyId, at: o.now(), via: 'share-key' });
      const warning = await o.audit({ event: 'admin-key-copy-sent', id, to: target.uuid, adminKeyId: pin.adminKeyId });
      if (warning !== undefined) o.say(`[warn] ${warning}\n`);
      sent.push({ uuid: target.uuid, name: target.name, id });
    }
    const missing = confirmed.filter((t) => !sent.some((s) => s.uuid === t.uuid)).map((t) => t.name);
    const formatted = formatForCli(report, 'the key copy', retryShareKey(missing.length > 0 ? missing : confirmed.map((t) => t.name)), { configDir, detail: o.detail });
    if (formatted.out) o.say(formatted.out);
    for (const s of sent) {
      o.say(`[ok] copy delivered to "${printable(s.name)}": there, run \`machine admin key accept ${s.id}\`\n`);
    }
    return { sent, declined, distribution: { report, formatted } };
  } finally {
    key.privateKeyPkcs8.fill(0);
  }
}
