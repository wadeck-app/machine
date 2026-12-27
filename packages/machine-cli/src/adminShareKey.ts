import {
  ADMIN_KEY_COPY_LIFETIME_SECONDS,
  adminKeyCopyDocumentId,
  adminKeyCopyShortCode,
  buildAdminKeyCopyDocument,
  checkSharedPassphrase,
  resolveMachineRef,
  sharedCopyProblem,
  SHARED_COPY_ITERATIONS,
  sharedPassphraseWarning,
  type AdminKeyEnvelope,
  type Json,
} from '@wadeck-app/machine-core';
import { readAdminPin, unlockAdminKey, type AdminPin, type Prompt } from './admin.js';
import { estimateUnlockMs, runKeyReencrypt, sharedPassphraseRule } from './adminKeyCommand.js';
import { asLines, unlockAdminKeyRetry, withPassphraseRetry } from './passphraseRetry.js';
import { adminKeyFileForApproval } from './adminKeyCopy.js';
import { copyHolder, recordCopySent } from './adminKeyCopyLedger.js';
import { networkAliasMap } from './aliasesStore.js';
import { UnresolvedReferenceError } from './adminRevoke.js';
import { directDeliveryFor, type DirectDelivery } from './directDelivery.js';
import { currentDeliveryWake } from './deliveryWake.js';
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
import { clockText, relativeText } from './humanTime.js';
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
  /** Milliseconds, for the timed unlock that shows the cost of the floor (default `performance.now`). */
  clock?: () => number;
  /** Tests inject the direct channel; the default is the real one of this configuration directory (woken first when the target sleeps and has a wake setup). */
  direct?: DirectDelivery;
}

/** A refusal that ends the command as `[fail] <message>`, `Fix: <fix>`, `Details: <log>` (`out.fail`): nothing was signed or sent. */
export class ShareKeyRefusal extends Error {
  constructor(
    message: string,
    readonly fix: string,
  ) {
    super(message);
    this.name = 'ShareKeyRefusal';
  }
}

export interface ShareKeyResult {
  /** `delivered`: the target acknowledged the copy over the direct channel. `left-at-relay`: only stored in the relay inbox, it installs it when it reads it. */
  sent: Array<{ uuid: string; name: string; id: string; code: string; delivery: 'delivered' | 'left-at-relay' }>;
  /** The machines the person did not confirm: nothing was sent to them. */
  declined: string[];
  /** The machines that already hold a copy and were left out (no --resend): nothing was asked or sent for them. */
  skipped: string[];
  /** The machines that ANSWERED and refused the copy: `reason` is their reason code, `message` their own words. Not sent, not recorded as holding a copy. */
  refused: Array<{ uuid: string; name: string; reason: string; message: string }>;
  distribution: { report: DistributionReport; formatted: FormattedDistribution };
}

const printable = (text: string): string => text.replace(/[^\x20-\x7e]/g, '?');
/** "10 min ago at 14:32" in local time (the clock of the person, never raw ISO Z). */
const sentText = (held: { at: number; via: string }, now: number): string => `sent ${relativeText(held.at, now)} at ${clockText(held.at, now)}, via ${held.via === 'approval' ? 'its approval' : 'share-key'}`;

const oneLineText = (text: string): string => printable(text.replace(/\s+/g, ' ').trim());

// The advice the target gives for a copy it keeps out (documentApply.ts), said from its side: "move it away (<path>) if you want this one, then ask the sender to send it again (... <this machine> --resend)".
const TARGET_ADVICE = /\.? ?(?:A copy never overwrites: )?move it away \(([^)]*)\) if you want this one, then ask the sender to send it again \([^)]*\)$/;

/** The two lines a refusal is told with: cause (the target's reason and words, "this machine" naming the target) and Fix (its advice turned to the sender). */
export function refusalLines(x: { name: string; reason: string; message: string }): { cause: string; fix: string } {
  const name = printable(x.name);
  const message = oneLineText(x.message).replace(/\bthis machine\b/g, `"${name}"`);
  const advice = TARGET_ADVICE.exec(message);
  if (x.reason === 'install-refused' && advice !== null) {
    return {
      cause: `"${name}" refused the copy (${x.reason}): ${message.slice(0, advice.index)}${/A copy never overwrites: /.test(advice[0]) ? '. A copy never overwrites' : ''}`,
      fix: `on "${name}" move it away (${advice[1]}) if you want this one, then run \`machine admin share-key --to ${name} --resend\` here`,
    };
  }
  return {
    cause: `"${name}" refused the copy (${x.reason}): ${message}`,
    fix: `fix the cause on "${name}" (see \`machine requests\` or the activity log there), then run \`${retryShareKey([name])}\``,
  };
}

/** The command fails (exit 1) when a refusal left no machine with the copy; delivered and left-at-relay copies stay valid. */
export const shareKeyFailed = (r: ShareKeyResult): boolean => r.refused.length > 0 && r.sent.length === 0;

/** What `--json` prints: refused machines carry the reason code and the target's own message. */
export const shareKeyJson = (r: ShareKeyResult): Record<string, unknown> => ({ sent: r.sent, declined: r.declined, skipped: r.skipped, refused: r.refused, distribution: r.distribution.report });

export const retryShareKey =(names: string[]): string => `machine admin share-key --to ${names.join(',')}`;

export async function runShareKey(configDir: string, o: ShareKeyOptions): Promise<ShareKeyResult> {
  if (o.references.length === 0) {
    throw new ShareKeyRefusal('no machine is named to receive the copy (--to is empty): there is no --all, every copy is sent on purpose', 'machine admin share-key --to <machine>[,<machine>...]');
  }
  requireAdminKeyFile(configDir);
  const pin = readAdminPin(configDir);
  // The file of THIS machine, checked as a receiver would check it: a damaged or foreign file is never sent.
  let file = adminKeyFileForApproval(configDir, pin);
  if (file === undefined) {
    throw new ShareKeyRefusal('this machine has no encrypted admin key: nothing to send', 'run this on the machine that holds the admin key, or accept a copy first (`machine admin key`)');
  }
  const minimum = o.minIterations ?? SHARED_COPY_ITERATIONS;
  // Under the floor is not a refusal here: the re-encryption is offered below, after the machines are confirmed (nothing changes for a person who changes his mind).
  const weak = sharedCopyProblem(file, minimum) !== undefined;

  const network = loadNetwork(configDir, o.now());
  const self = adminMachineIdentity(configDir);
  const aliases = networkAliasMap(configDir);
  const machines = network.directory.machines();
  const targets: Array<{ uuid: string; name: string }> = [];
  for (const reference of o.references) {
    const resolved = resolveMachineRef(reference, machines, aliases);
    if (!resolved.ok) {
      if (self !== null && (reference.toLowerCase() === self.name || reference.toLowerCase() === self.uuid)) {
        throw new ShareKeyRefusal(`"${printable(reference)}" is this machine: it holds the file already`, 'name another machine with --to (`machine list` shows them)');
      }
      throw new UnresolvedReferenceError(`${resolved.message} (only machines this machine trusts can receive a copy: see \`machine list\`)`);
    }
    const found = machines.find((m) => m.uuid === resolved.uuid);
    if (found === undefined) {
      throw new ShareKeyRefusal(`cannot find the registration of ${resolved.uuid} in this machine's peer list: nothing was sent`, 'machine list shows the machines this machine trusts; enroll the machine again if it is missing');
    }
    if (targets.some((t) => t.uuid === found.uuid)) {
      throw new ShareKeyRefusal(`"${found.name}" is named twice in --to. Nothing was signed or sent`, 'name each machine once in --to');
    }
    targets.push({ uuid: found.uuid, name: found.name });
  }
  // A copy cannot be recalled: a machine that already received one is not sent a second by accident. Those are SKIPPED (one [warn] each) and the others go on;
  // only when every named machine holds one does the command fail. --resend skips nobody.
  const held = new Map<string, { at: number; via: string }>();
  for (const target of targets) {
    const h = copyHolder(configDir, target.uuid);
    if (h !== undefined && !o.resend) {
      held.set(target.uuid, h);
    }
  }
  const now = o.now();
  if (held.size === targets.length) {
    const resend = `machine admin share-key --to ${o.references.join(',')} --resend`;
    const again = 'A copy cannot be taken back; if it was rejected, lost or the machine was reinstalled, send it again with --resend';
    if (targets.length === 1) {
      const only = targets[0] as { uuid: string; name: string };
      throw new ShareKeyRefusal(`"${printable(only.name)}" already received a copy of the admin key (${sentText(held.get(only.uuid) as { at: number; via: string }, now)}): nothing was sent. ${again}`, resend);
    }
    const each = targets.map((t) => `"${printable(t.name)}" (${sentText(held.get(t.uuid) as { at: number; via: string }, now)})`).join(', ');
    throw new ShareKeyRefusal(`every named machine already received a copy of the admin key: ${each}. Nothing was sent. ${again}`, resend);
  }
  const skipped: string[] = [];
  const active: Array<{ uuid: string; name: string; reference: string }> = [];
  targets.forEach((t, i) => {
    const h = held.get(t.uuid);
    if (h === undefined) {
      active.push({ ...t, reference: o.references[i] as string });
    } else {
      skipped.push(t.name);
      o.say(`[warn] "${printable(t.name)}" already has a copy (${sentText(h, now)}): skipped; --resend sends it again\n`);
    }
  });
  // From here on only the machines that are really addressed: retries and fixes never name a skipped one.
  o = { ...o, references: active.map((a) => a.reference) };
  // No admin relay token: the copy goes straight to a machine that can be dialled; one that cannot is named as offline and NOT recorded as sent (relay-free.md section 10).
  const access = adminRelayAccess(configDir, o.client);

  // One warning line (what the copy allows, and that it cannot be taken back); the file, its KDF and the pending rule are facts for the log.
  o.say(`Admin key copy for ${active.map((t) => printable(t.name)).join(', ')}: with its passphrase the file can sign for the whole network; a copy cannot be taken back\n`);
  o.detail?.(`copy of the admin key ${pin.adminKeyId} to ${active.map((t) => `${printable(t.name)} (${t.uuid})`).join(', ')}: the file of this machine as it is, protected by its passphrase (${file.kdf.iterations} KDF iterations); each machine keeps it PENDING until its owner runs \`machine admin key accept\``);
  const confirmed: Array<{ uuid: string; name: string }> = [];
  const declined: string[] = [];
  for (const target of active) {
    let answer: string;
    try {
      answer = await o.ask(`Send an encrypted copy of the admin key to "${printable(target.name)}" (${target.uuid})? [y/N] `);
    } catch (e) {
      if (e instanceof PromptTimeoutError) {
        throw e;
      }
      throw new ShareKeyRefusal(`no terminal to confirm the copy for "${printable(target.name)}". Nothing was signed or sent`, `run \`${retryShareKey(o.references)}\` in a terminal window`);
    }
    if (/^\s*(y|yes)\s*$/i.test(answer)) {
      confirmed.push(target);
    } else {
      declined.push(target.name);
      o.say(`"${printable(target.name)}" was not confirmed: nothing was sent to it\n`);
    }
  }
  if (confirmed.length === 0) {
    throw new ShareKeyRefusal('nothing was sent: no machine was confirmed. Nothing was signed', `run \`${retryShareKey(o.references)}\` again and answer y for the machine to send to`);
  }

  // The new passphrase typed for the re-encryption signs this very command: it is not typed a second time.
  let preset: string | undefined;
  if (weak) {
    const done = await offerReencrypt(configDir, pin, file, minimum, o);
    file = done.file;
    preset = done.passphrase;
  }

  // The passphrase is typed once (again after a typo): never sent, only checked for strength below.
  let typed = '';
  const key = await unlockAdminKeyRetry(
    configDir,
    async (label) => {
      if (preset !== undefined) {
        typed = preset;
        preset = undefined;
        return typed;
      }
      typed = await o.prompt(label);
      return typed;
    },
    asLines(o.say),
  );
  o.say('Signing...\n');
  try {
    const strong = checkSharedPassphrase(typed);
    if (!strong.ok) {
      throw new ShareKeyRefusal(`${strong.message}. Nothing was signed or sent`, 'run `machine admin key reencrypt` and choose a passphrase of at least 12 characters, then share again');
    }
    // Said once: after a re-encryption the re-encrypt step has already warned.
    const warning = weak ? undefined : sharedPassphraseWarning(typed);
    if (warning !== undefined) {
      o.say(`[warn] ${warning}\n`);
    }
    typed = '';
    const registrations = trustedRegistrations(configDir, o.now());
    const report = emptyReport();
    report.machines = confirmed.length;
    const sender = { client: access.client, adminUuid: self?.uuid ?? null, now: o.now, configDir, direct: o.direct ?? directDeliveryFor(configDir, { now: o.now, wake: currentDeliveryWake() }) };
    const issuedAt = o.now();
    const attempted: Array<{ uuid: string; name: string }> = [];
    for (const target of confirmed) {
      attempted.push(target);
      const registration = registrations.find((r) => r.body.uuid === target.uuid);
      const goOn = await put(sender, report, target, 'admin-key-copy', () => {
        if (registration === undefined) {
          throw new Error(`this machine does not trust the registration of "${target.name}" any more: enroll it again, then share`);
        }
        return buildAdminKeyCopyDocument(
          { to: target.uuid, from: self?.uuid ?? null, file, issuedAt, expiresAt: issuedAt + ADMIN_KEY_COPY_LIFETIME_SECONDS, recipientIdentityPublicKey: registration.body.identityPublicKey },
          key.privateKeyPkcs8,
        );
      });
      if (!goOn) {
        break;
      }
    }
    // Recorded only for a machine whose document was attempted and reached it (or the relay inbox): not after a failure, not for one that was offline (no relay: nothing holds the copy), and not for the ones after an abort.
    const failed = new Set([...report.failures.map((f) => f.toUuid), ...(report.offline ?? []).map((x) => x.toUuid)]);
    // A target that ANSWERED and refused the copy (MACH-159) did not take it: it is told as refused, never as sent, and nothing is recorded for it.
    const refusals = new Map<string, NonNullable<DistributionReport['fallbacks']>[number]>();
    for (const f of report.fallbacks ?? []) if (f.kind === 'admin-key-copy' && f.code === 'refused' && !failed.has(f.toUuid)) {
      refusals.set(f.toUuid, f);
    }
    const refused: ShareKeyResult['refused'] = [];
    for (const target of attempted) {
      const f = refusals.get(target.uuid);
      if (f !== undefined) {
        refused.push({ uuid: target.uuid, name: target.name, reason: f.refusal?.reason ?? 'refused', message: f.refusal?.message ?? f.cause });
      }
    }
    const delivered = attempted.filter((t) => !failed.has(t.uuid) && !refusals.has(t.uuid));
    const sent: ShareKeyResult['sent'] = [];
    for (const target of delivered) {
      const id = adminKeyCopyDocumentId(target.uuid, file);
      recordCopySent(configDir, { uuid: target.uuid, name: target.name, adminKeyId: pin.adminKeyId, at: o.now(), via: 'share-key' });
      const warning = await o.audit({ event: 'admin-key-copy-sent', id, to: target.uuid, adminKeyId: pin.adminKeyId });
      if (warning !== undefined) {
        o.say(`[warn] ${warning}\n`);
      }
      sent.push({ uuid: target.uuid, name: target.name, id, code: adminKeyCopyShortCode(id), delivery: (report.direct ?? []).some((d) => d.toUuid === target.uuid && d.kind === 'admin-key-copy') ? 'delivered' : 'left-at-relay' });
    }
    const missing = confirmed.filter((t) => !sent.some((s) => s.uuid === t.uuid) && !refusals.has(t.uuid)).map((t) => t.name);
    // The refused machines are told below with their own words: the generic rows would call their copy "stored by the relay".
    const shown: DistributionReport = { ...report, machines: report.machines - refused.length, delivered: Math.max(0, report.delivered - refused.length), ...(report.fallbacks !== undefined ? { fallbacks: report.fallbacks.filter((f) => !refusals.has(f.toUuid) || f.kind !== 'admin-key-copy') } : {}) };
    const formatted = formatForCli(shown, 'the key copy', retryShareKey(missing.length > 0 ? missing : confirmed.filter((t) => !refusals.has(t.uuid)).map((t) => t.name)), { configDir, detail: o.detail });
    for (const x of refused) o.detail?.(`${x.name} (${x.uuid}): admin-key-copy refused (${x.reason}): ${oneLineText(x.message)}; the document was also kept by the relay`);
    // Every machine refused: "no other peer to inform" would be a false [ok] (the refusals are told below).
    const rows = shown.machines === 0 && refused.length > 0 ? formatted.out.replace('[ok] no other peer to inform\n', '') : formatted.out;
    if (rows) {
      o.say(rows);
    }
    for (const s of sent) {
      const name = printable(s.name);
      if (s.delivery === 'delivered') {
        o.say(`[ok] copy delivered to "${name}": there, run \`machine admin key accept ${adminKeyCopyShortCode(s.id)}\`\n`);
      } else {
        // Only a machine that could not be reached is "back" later (and wakeable); one that answered and refused, or was never dialled, reads the inbox at its next check.
        const unreachable = (report.fallbacks ?? []).some((x) => x.toUuid === s.uuid && (x.code === 'unreachable' || x.code === 'unknown-peer' || x.code === 'no-answer'));
        const when = unreachable ? `it installs when ${name} is back (\`machine wake ${name}\` wakes it now)` : 'it installs it at its next inbox check';
        o.say(`[ok] copy left for "${name}" at the relay: ${when}, then run \`machine admin key accept ${adminKeyCopyShortCode(s.id)}\` there\n`);
      }
    }
    // [warn] while another machine took the copy, [fail] when none did; the cause is the target's own reason, the Fix is its advice said to the sender.
    const tag = sent.length > 0 ? '[warn]' : '[fail]';
    for (const x of refused) {
      const told = refusalLines(x);
      o.say(`${tag} ${told.cause}\nFix: ${told.fix}\n`);
    }
    if (refused.length > 0) {
      const left = sent.filter((s) => s.delivery === 'left-at-relay').length;
      o.say(`Summary: ${sent.length - left} delivered, ${left} left at the relay, ${refused.length} refused${skipped.length > 0 ? `, ${skipped.length} skipped (already had a copy)` : ''}\n`);
    } else if (skipped.length > 0) {
      const names = (list: string[]): string => (list.length > 0 ? list.map((n) => `"${printable(n)}"`).join(', ') : 'nobody');
      o.say(`Summary: copy sent to ${names(sent.map((x) => x.name))}; skipped, already had a copy: ${names(skipped)}\n`);
    }
    return { sent, declined, skipped, refused, distribution: { report, formatted } };
  } finally {
    key.privateKeyPkcs8.fill(0);
  }
}

/**
 * The file of this machine is under the cost a copy needs (T-131: a stolen copy can be guessed offline, with no limit on the attempts). Says why and what changes,
 * unlocks it ONCE (the same passphrase prompts and retries as every unlock) to show what the floor costs here, asks y/N, then runs the re-encrypt step
 * (`runKeyReencrypt`: the rule and an example are said before the first new-passphrase prompt). Returns the new file and the new passphrase (memory only).
 */
async function offerReencrypt(configDir: string, pin: AdminPin, file: AdminKeyEnvelope, minimum: number, o: ShareKeyOptions): Promise<{ file: AdminKeyEnvelope; passphrase: string }> {
  const retry = retryShareKey(o.references);
  o.say(
    `This admin key file uses ${file.kdf.iterations} KDF iterations and a copy needs ${minimum}: a stolen copy can be guessed offline, with no limit on the attempts, so a copy leaves only with the stronger protection.\n` +
      'A copy of the admin key file leaves this machine for good. Re-encrypting replaces the file of THIS machine: if you choose a new passphrase, the current one no longer opens it; you may also keep the current one. Copies already sent are not changed.\n\n',
  );
  const clock = o.clock ?? ((): number => performance.now());
  let current = '';
  let milliseconds = 0;
  await withPassphraseRetry(async () => {
    let start = 0;
    const pair = await unlockAdminKey(configDir, async (label) => {
      current = await o.prompt(label);
      start = clock();
      return current;
    });
    milliseconds = Math.round(clock() - start);
    pair.privateKeyPkcs8.fill(0);
  }, asLines(o.say));
  o.say(`Unlocking this key takes about ${milliseconds} ms now and would take about ${estimateUnlockMs(milliseconds, file.kdf.iterations, minimum)} ms at ${minimum} iterations (an estimate, measured once on this machine).\n`);
  let answer: string;
  try {
    answer = await o.ask('Re-encrypt the admin key file now and continue? [y/N] ');
  } catch (e) {
    if (e instanceof PromptTimeoutError) {
      throw e;
    }
    throw new ShareKeyRefusal('no terminal to confirm the re-encryption of the admin key file. Nothing was signed or sent', `run \`${retry}\` in a terminal window`);
  }
  if (!/^\s*(y|yes)\s*$/i.test(answer)) {
    throw new ShareKeyRefusal(
      `the admin key file was not re-encrypted, so it cannot be copied: its cost (${file.kdf.iterations} KDF iterations) is under the ${minimum} a copy needs. Nothing was signed or sent`,
      `run \`${retry}\` again and answer y, or run \`machine admin key reencrypt\` first`,
    );
  }
  let passphrase: string;
  try {
    passphrase = await runKeyReencrypt(configDir, { prompt: o.prompt, say: o.say, now: o.now }, { iterations: minimum, currentPassphrase: current, intro: 'rule' });
  } catch (e) {
    if (e instanceof PromptTimeoutError) {
      throw e;
    }
    throw new ShareKeyRefusal((e as Error).message, `run \`${retry}\` again and type a new passphrase of at least 12 characters, or press Enter to keep the current one`);
  }
  const next = adminKeyFileForApproval(configDir, pin);
  if (next === undefined) {
    throw new ShareKeyRefusal('the re-encrypted admin key file cannot be read back. Nothing was signed or sent', 'run `machine admin key` to check the file, then share again');
  }
  return { file: next, passphrase };
}
