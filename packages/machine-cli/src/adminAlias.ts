import { planAliasChange, resolveMachineRef, type AliasEntry, type SignedAliases } from '@wadeck-app/machine-core';
import { readAdminPin, type Prompt } from './admin.js';
import { asLines, unlockAdminKeyRetry } from './passphraseRetry.js';
import { UnresolvedReferenceError } from './adminRevoke.js';
import { aliasesFile, readAliasesList, signAliasesFor } from './aliasesStore.js';
import {
  RETRY_ALIASES,
  adminMachineIdentity,
  adminMachineUuid,
  adminRelayAccess,
  distributeAliases,
  formatForCli,
  requireAdminKeyFile,
  type DistributionReport,
  type FormattedDistribution,
} from './distribute.js';
import { directDeliveryFor } from './directDelivery.js';
import { currentDeliveryWake } from './deliveryWake.js';
import { loadNetwork, resolveRevokedMachine } from './network.js';
import { PromptTimeoutError } from './prompt.js';
import type { RelayClient } from './relayClient.js';

// `machine admin alias set <alias> <machine>`, `rm <alias>`, `list`, `send` (decision 116): the admin signs the network aliases (a list of alias -> machine uuid),
// keeps it, and sends it to every trusted machine as a sealed `aliases` document. An alias is a label for a human, never a right. A failure of the sending never
// undoes the signature: it is reported with the exact retry (`machine admin alias send`, which sends the stored list again and signs nothing).

export type AliasAdminOptions = (
  | { action: 'set'; alias: string; reference: string }
  | { action: 'rm'; alias: string }
  | { action: 'list' }
  | { action: 'send' }
) & {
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
  /** Tests only: replaces the delivery of the signed list. */
  distribute?: typeof distributeAliases;
};

export interface AliasAdminOutcome {
  /** What the command prints on the normal output (only `list` has anything beyond what `say` already printed). */
  out: string;
  entries: Array<{ alias: string; uuid: string; name?: string }>;
  serial?: number;
  /** A new list was signed. */
  signed: boolean;
  /** Absent when nothing was sent (a list or a no-op). */
  distribution: { report: DistributionReport; formatted: FormattedDistribution } | undefined;
}

const printable = (text: string): string => text.replace(/[^\x20-\x7e]/g, '?');

function machinesOf(configDir: string, now: number): Array<{ uuid: string; name: string }> {
  const self = adminMachineIdentity(configDir);
  return [...loadNetwork(configDir, now).directory.machines(), ...(self !== null ? [{ uuid: self.uuid, name: self.name }] : [])];
}

function view(entries: readonly AliasEntry[], machines: ReadonlyArray<{ uuid: string; name: string }>): AliasAdminOutcome['entries'] {
  return entries.map((e) => {
    const name = machines.find((m) => m.uuid === e.uuid)?.name;
    return { alias: e.alias, uuid: e.uuid, ...(name === undefined ? {} : { name }) };
  });
}

export async function runAliasAdmin(configDir: string, o: AliasAdminOptions): Promise<AliasAdminOutcome> {
  requireAdminKeyFile(configDir);
  const adminPublicKey = readAdminPin(configDir).adminPublicKey;
  const stored = readAliasesList(configDir, adminPublicKey);
  const machines = machinesOf(configDir, o.now());
  const nameOf = (uuid: string): string => machines.find((m) => m.uuid === uuid)?.name ?? uuid;

  if (o.action === 'list') {
    const entries = view(stored?.body.entries ?? [], machines);
    if (stored === undefined) {
      return { out: `no network alias is signed on this machine (${aliasesFile(configDir)} does not exist): set one with \`machine admin alias set <alias> <machine>\`\n`, entries, signed: false, distribution: undefined };
    }
    const lines = entries.length === 0 ? ['  (none: the list is empty)'] : entries.map((e) => `  ${e.alias} -> ${e.name ?? e.uuid} (${e.uuid})`);
    const head = `Network aliases (list serial ${stored.body.serial}, signed ${new Date(stored.body.issuedAt * 1000).toISOString()}):\n`;
    return { out: `${head}${lines.join('\n')}\n`, entries, serial: stored.body.serial, signed: false, distribution: undefined };
  }

  let signed: SignedAliases;
  let key: Awaited<ReturnType<typeof unlockAdminKeyRetry>>;
  let newlySigned = false;

  if (o.action === 'send') {
    if (stored === undefined) {
      throw new Error(`no network alias to send: ${aliasesFile(configDir)} does not exist. Set one with \`machine admin alias set <alias> <machine>\`. Nothing was signed`);
    }
    signed = stored;
    o.say('Sending the network aliases again (nothing is signed again)\n');
    o.detail?.(`list serial ${stored.body.serial}`);
    key = await unlockAdminKeyRetry(configDir, o.prompt, asLines(o.say));
    o.say('Signing...\n');
  } else {
    const current = stored?.body.entries ?? [];
    let change: Parameters<typeof planAliasChange>[0]['change'];
    if (o.action === 'set') {
      // The target is resolved WITHOUT aliases (none is passed): an alias always points to a machine, never to another alias.
      const resolved = resolveMachineRef(o.reference, machines);
      if (!resolved.ok) {
        const gone = resolveRevokedMachine(configDir, o.reference, {});
        if (gone.ok) {
          throw new UnresolvedReferenceError(`"${printable(gone.machine.name ?? gone.machine.uuid)}" (${gone.machine.uuid}) is revoked here: an alias never points to a revoked machine. Nothing was signed`);
        }
        throw new UnresolvedReferenceError(`${resolved.message} (an alias points to a machine this one trusts, or to this machine; \`machine list\` shows them)`);
      }
      change = { action: 'set', alias: o.alias, uuid: resolved.uuid };
    } else {
      change = { action: 'rm', alias: o.alias };
    }
    const plan = planAliasChange({ change, current, machines, revoked: [] });
    if (!plan.ok) {
      throw new Error(`${plan.message}. Nothing was signed`);
    }
    if (plan.normalized) {
      o.say(`[info] using the alias "${plan.alias}" (typed: "${printable(o.alias)}")\n`);
    o.detail?.('an alias is lowercase letters, digits and hyphens, and references are case-insensitive');
    }
    if (!plan.changed) {
      const uuid = (change as { uuid: string }).uuid;
      o.say(`[info] the network alias "${plan.alias}" already points to "${printable(nameOf(uuid))}": nothing to sign. \`${RETRY_ALIASES}\` sends the stored list again\n`);
      return { out: '', entries: view(plan.entries, machines), ...(stored === undefined ? {} : { serial: stored.body.serial }), signed: false, distribution: undefined };
    }
    const target = o.action === 'set' ? (change as { uuid: string }).uuid : (current.find((e) => e.alias === plan.alias) as AliasEntry).uuid;
    o.say(`${o.action === 'set' ? '+' : '-'} alias ${plan.alias} -> ${printable(nameOf(target))}\n`);
    o.detail?.(`${plan.alias} -> ${printable(nameOf(target))} (${target}); ${plan.entries.length} network alias(es) after this change, sent to every trusted machine as a sealed document`);
    const question = o.action === 'set' ? `Set the network alias "${plan.alias}" -> "${printable(nameOf(target))}"? [y/N] ` : `Remove the network alias "${plan.alias}"? [y/N] `;
    let answer: string;
    try {
      answer = await o.ask(question);
    } catch (e) {
      if (e instanceof PromptTimeoutError) {
        throw e;
      }
      throw new Error(`no terminal to confirm the change: run \`machine admin alias ${o.action} ${o.alias}${o.action === 'set' ? ` ${o.reference}` : ''}\` in a terminal window. Nothing was signed`);
    }
    if (!/^\s*(y|yes)\s*$/i.test(answer)) {
      throw new Error('not changed: the change was not confirmed. Nothing was signed');
    }
    key = await unlockAdminKeyRetry(configDir, o.prompt, asLines(o.say));
    o.say('Signing...\n');
    // Dated AFTER the passphrase was typed: a slow prompt must not backdate the list.
    signed = signAliasesFor(configDir, { adminPrivateKeyPkcs8: key.privateKeyPkcs8, adminPublicKey, now: o.now(), entries: plan.entries });
    newlySigned = true;
    o.detail?.(`network aliases signed (list serial ${signed.body.serial}, ${plan.entries.length} alias(es))`);
  }

  const entries = view(signed.body.entries, machines);
  const outcome = { out: '', entries, serial: signed.body.serial, signed: newlySigned };
  // No admin relay token: the list goes straight to the machines that can be dialled, the others are named as offline (relay-free.md section 10).
  const access = adminRelayAccess(configDir, o.client);
  let report: DistributionReport;
  try {
    report = await (o.distribute ?? distributeAliases)(configDir, signed, { client: access.client, adminPrivateKeyPkcs8: key.privateKeyPkcs8, adminUuid: adminMachineUuid(configDir), now: o.now, configDir, direct: directDeliveryFor(configDir, { now: o.now, wake: currentDeliveryWake() }) });
  } catch (e) {
    report = { delivered: 0, alreadyThere: 0, failures: [{ toUuid: adminMachineUuid(configDir) ?? '-', toName: 'the network aliases', kind: 'machine', id: undefined, message: (e as Error).message }], aborted: false, machines: 0 };
  }
  const formatted = formatForCli(report, 'the network aliases', RETRY_ALIASES, { configDir, detail: o.detail });
  if (formatted.out) {
    o.say(formatted.out);
  }
  return { ...outcome, distribution: { report, formatted } };
}
