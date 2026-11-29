import { buildRenamedRegistration, buildRenamedSelfRegistration, DOCUMENT_SKEW_SECONDS, normalizeMachineName, NOT_YET_VALID_LEEWAY_SECONDS, registrationReplaces, resolveMachineRef, SELF_RENAME_VALIDITY_DAYS, signRegistration, verifyRegistration, type RegistrationBody, type SignedRegistration } from '@wadeck-app/machine-core';
import { readAdminPin, unlockAdminKey, type Prompt } from './admin.js';
import { UnresolvedReferenceError } from './adminRevoke.js';
import { adminMachineIdentity, adminMachineUuid, adminRelayAccess, distributeRename, distributeSelfRename, formatDistribution, requireAdminKeyFile, type DistributionReport, type FormattedDistribution } from './distribute.js';
import { directDeliveryFor } from './directDelivery.js';
import { clockText, expiryText } from './humanTime.js';
import { readMachine, readNameSerial, readSelfRegistration, setMachineName } from './identity.js';
import { importPeer, installedRevocations, loadNetwork, registeredSerial, resolveRevokedMachine, trustedRegistrations } from './network.js';
import { PromptTimeoutError } from './prompt.js';
import type { RelayClient } from './relayClient.js';
import { networkAliasMap } from './aliasesStore.js';

// `machine admin rename <machine> <new-name>` (decision 114): the admin re-issues the registration of a machine with the SAME uuid and identity key, the new
// name, serial + 1 and the SAME expiry (a rename of ANOTHER machine never extends its trust; the admin machine itself is the exception, see `renameThisMachine`), signs it (passphrase asked here, never kept), trusts it on this machine, then sends it through the same distribution as an
// approval (peer documents to the others, the registration of the others to the machine) plus a `self-registration` document so the machine takes its new name.
// A failure of the sending never undoes the rename: it is reported with the exact retry, which is the same command with the new name twice.
// The admin machine itself (decision 120) has its own path, `renameThisMachine`, at the end of this file.

export interface RenameOptions {
  reference: string;
  newName: string;
  prompt: Prompt;
  /** Visible question; rejects without a terminal. */
  ask: (label: string) => Promise<string>;
  say: (text: string) => void;
  /** Epoch seconds. */
  now: () => number;
  /** Tests inject a client; the default uses the admin token of this machine. */
  client?: RelayClient;
}

export interface RenameOutcome {
  uuid: string;
  oldName: string;
  newName: string;
  serial: number;
  /** The documents of an earlier rename were sent again: nothing was signed. */
  resent: boolean;
  /** Absent when this machine has no admin relay token (nobody was told). */
  distribution: { report: DistributionReport; formatted: FormattedDistribution } | undefined;
}

/** The command that sends the documents of a rename again (same name twice: nothing to change, only to send). */
export const retryRename = (name: string): string => `machine admin rename ${name} ${name}`;

const printable = (text: string): string => text.replace(/[^\x20-\x7e]/g, '?');

export async function runRename(configDir: string, o: RenameOptions): Promise<RenameOutcome> {
  requireAdminKeyFile(configDir);
  const network = loadNetwork(configDir, o.now());
  const aliases = networkAliasMap(configDir);
  const self = adminMachineIdentity(configDir);
  const everyone = [...(self !== null ? [{ uuid: self.uuid, name: self.name }] : []), ...network.directory.machines()];
  const resolved = resolveMachineRef(o.reference, everyone, aliases);
  // THIS machine (decision 120): its peers hold one registration of it each, there is none here to re-issue: its own path.
  if (resolved.ok && self !== null && resolved.uuid === self.uuid) return renameThisMachine(configDir, o, self, network, aliases);
  if (!resolved.ok) {
    const gone = resolveRevokedMachine(configDir, o.reference, aliases);
    if (gone.ok) {
      throw new Error(
        `"${printable(gone.machine.name ?? gone.machine.uuid)}" (${gone.machine.uuid}) is revoked here: a revoked machine cannot be renamed. Enroll it again (\`machine join\` there, then \`machine admin approve\` here) and it takes the name it joins with. Nothing was signed`,
      );
    }
    throw new UnresolvedReferenceError(`${resolved.message} (only machines this machine currently trusts can be renamed; \`machine list\` shows them)`);
  }
  const current = trustedRegistrations(configDir, o.now()).find((r) => r.body.uuid === resolved.uuid);
  const peer = network.directory.find(resolved.uuid);
  if (current === undefined || peer === undefined) {
    throw new Error(`cannot find the registration of ${resolved.uuid} in this machine's peer list: nothing was renamed`);
  }

  const normalized = normalizeMachineName(o.newName);
  if (!normalized.ok) {
    throw new Error(`invalid new name ${JSON.stringify(o.newName)}: it has no letter or digit to build a machine name from. Use letters, digits and hyphens, for example: machine admin rename ${o.reference} mac-m2. Nothing was signed`);
  }
  const newName = normalized.name;
  if (normalized.changed) {
    o.say(`[info] using the name "${newName}" (typed: "${printable(o.newName)}"; a name is lowercase letters, digits and hyphens, and references are case-insensitive)\n`);
  }

  const outcome = (serial: number, resent: boolean): Omit<RenameOutcome, 'distribution'> => ({ uuid: current.body.uuid, oldName: current.body.name, newName, serial, resent });
  const revokedUpTo = installedRevocations(configDir)
    .filter((entry) => entry.uuid === current.body.uuid)
    .reduce<number | undefined>((best, entry) => (best === undefined || entry.serial > best ? entry.serial : best), undefined);
  const machines = [...network.directory.machines(), ...(self !== null ? [{ uuid: self.uuid, name: self.name }] : [])];

  let signed = current;
  let resent = false;
  let key: Awaited<ReturnType<typeof unlockAdminKey>>;
  if (newName === current.body.name) {
    // The machine already has that name: this is the retry of a rename whose sending failed. Nothing is signed or changed, the documents are sent again.
    resent = true;
    o.say(`"${printable(current.body.name)}" is already named "${printable(newName)}": sending the documents of the rename again (nothing is signed again, safe to repeat).\n`);
    o.say('Enter the admin passphrase to sign the documents, Ctrl-C to cancel.\n');
    key = await unlockAdminKey(configDir, o.prompt);
  } else {
    const planned = buildRenamedRegistration({ uuid: current.body.uuid, current: current.body, newName, machines, networkAliases: aliases, revokedUpTo, now: o.now() });
    if (!planned.ok) throw new Error(`${planned.message}. Nothing was signed`);
    o.say(
      [
        `Renaming "${printable(current.body.name)}"`,
        `  name          ${printable(current.body.name)} -> ${newName}`,
        `  uuid          ${current.body.uuid}`,
        `  serial        ${current.body.serial} -> ${planned.body.serial}`,
        `  registration  ${expiryText(current.body.validTo, o.now())} (unchanged: a rename never extends it)`,
        '',
        '',
      ].join('\n'),
    );
    let answer: string;
    try {
      answer = await o.ask(`Rename "${printable(current.body.name)}" to "${newName}"? [y/N] `);
    } catch (e) {
      if (e instanceof PromptTimeoutError) throw e;
      throw new Error(`no terminal to confirm the rename of "${printable(current.body.name)}": run \`machine admin rename ${o.reference} ${newName}\` in a terminal window. Nothing was signed`);
    }
    if (!/^\s*(y|yes)\s*$/i.test(answer)) throw new Error('not renamed: the rename was not confirmed. Nothing was signed');

    o.say('Enter the admin passphrase to sign the new registration, Ctrl-C to cancel.\n');
    key = await unlockAdminKey(configDir, o.prompt);
    // Dated AFTER the passphrase was typed: a slow prompt must not backdate the registration.
    const body = buildRenamedRegistration({ uuid: current.body.uuid, current: current.body, newName, machines, networkAliases: aliases, revokedUpTo, now: o.now() });
    if (!body.ok) throw new Error(`${body.message}. Nothing was signed`);
    const replaces: RegistrationBody = body.body;
    const verdict = registrationReplaces(current.body, replaces);
    if (!verdict.ok) throw new Error(`internal: the renamed registration would not replace the held one (${verdict.message}). Nothing was signed`);
    signed = signRegistration(replaces, key.privateKeyPkcs8);
    // Trust it here first, keeping the pair secret this machine already shares with the renamed machine (a rename changes no key and no secret of this pair).
    importPeer(configDir, { registration: signed, pairSecret: peer.pairSecret.toString('base64url') }, { now: o.now() });
    o.say(`[ok] "${printable(current.body.name)}" is now "${newName}" on this machine (registration serial ${signed.body.serial}).\n`);
    o.say(
      [
        'What changes and what does not:',
        `  - policies, network aliases, connection settings and notice recipients refer to the machine by its uuid: they keep working`,
        `  - \`machine run ${printable(current.body.name)}\` and every other reference by the old name stop working: use "${newName}", the uuid or an alias`,
        '  - lines already written in the run log keep the old name; the audit log shows the current name',
        '  - the other machines and the renamed one learn the new name from the documents sent now',
        '',
        '',
      ].join('\n'),
    );
  }

  const access = adminRelayAccess(configDir, o.client);
  if (access === undefined) {
    o.say(
      `[warn] the rename was NOT distributed: this machine has no admin relay token, so "${printable(newName)}" and its peers do not know the new name yet. ` +
        `Run \`machine admin login\` (confirm the request in the relay console), then \`${retryRename(newName)}\`\n`,
    );
    return { ...outcome(signed.body.serial, resent), distribution: undefined };
  }
  let report: DistributionReport;
  try {
    report = await distributeRename(configDir, current.body.uuid, { client: access.client, adminPrivateKeyPkcs8: key.privateKeyPkcs8, adminUuid: adminMachineUuid(configDir), now: o.now, configDir, direct: directDeliveryFor(configDir, { now: o.now }) });
  } catch (e) {
    report = { delivered: 0, alreadyThere: 0, failures: [{ toUuid: current.body.uuid, toName: newName, kind: 'machine', id: undefined, message: (e as Error).message }], aborted: false, machines: 0 };
  }
  const formatted = formatDistribution(report, 'the rename', retryRename(newName));
  if (formatted.out) o.say(formatted.out);
  return { ...outcome(signed.body.serial, resent), distribution: { report, formatted } };
}

type Network = ReturnType<typeof loadNetwork>;

/**
 * `machine admin rename <this machine> <new-name>` (decision 120). The admin machine holds no registration of itself: each peer holds the one issued at its own approval
 * (own serial, own expiry). ONE new registration replaces them all: same uuid and identity key, the new name, `serial` = now, valid SELF_RENAME_VALIDITY_DAYS days from now,
 * signed by the admin key: unlike the rename of another machine, this one RENEWS the trust of this machine on every peer (the peers' expiries differ and none is kept), so the
 * prompt says so with the date. This machine applies it itself (identity.json: name, serial and the registration, one atomic write: a `self-registration` document sent to
 * oneself would be pointless), then every peer gets it as a normal `peer` document (direct first, relay inbox as fallback) carrying the pair secret it already shares with
 * this machine, unchanged: no session and no sleeping peer is cut off. A failure of the sending never undoes the rename: same retry command (the new name twice).
 */
async function renameThisMachine(configDir: string, o: RenameOptions, self: { uuid: string; name: string }, network: Network, aliases: Record<string, string>): Promise<RenameOutcome> {
  const identity = readMachine(configDir);
  const pin = readAdminPin(configDir);
  const normalized = normalizeMachineName(o.newName);
  if (!normalized.ok) {
    throw new Error(`invalid new name ${JSON.stringify(o.newName)}: it has no letter or digit to build a machine name from. Use letters, digits and hyphens, for example: machine admin rename ${o.reference} main. Nothing was signed`);
  }
  const newName = normalized.name;
  if (normalized.changed) {
    o.say(`[info] using the name "${newName}" (typed: "${printable(o.newName)}"; a name is lowercase letters, digits and hyphens, and references are case-insensitive)\n`);
  }
  const heldSerial = Math.max(readNameSerial(configDir), registeredSerial(configDir, self.uuid) ?? 0);
  const revokedUpTo = installedRevocations(configDir)
    .filter((entry) => entry.uuid === self.uuid)
    .reduce<number | undefined>((best, entry) => (best === undefined || entry.serial > best ? entry.serial : best), undefined);
  const machines = [...network.directory.machines(), { uuid: self.uuid, name: self.name }];
  const plan = (now: number) =>
    buildRenamedSelfRegistration({ self: { uuid: self.uuid, name: self.name, identityPublicKey: identity.identity.publicKey }, adminKeyId: pin.adminKeyId, heldSerial, newName, machines, networkAliases: aliases, revokedUpTo, now });
  const outcome = (serial: number, resent: boolean): Omit<RenameOutcome, 'distribution'> => ({ uuid: self.uuid, oldName: self.name, newName, serial, resent });

  let signed: SignedRegistration;
  let resent = false;
  let key: Awaited<ReturnType<typeof unlockAdminKey>>;
  if (newName === self.name) {
    // Retry of a rename whose sending failed: the registration this machine signed for itself is sent again, nothing is signed.
    const kept = readSelfRegistration(configDir);
    if (kept === undefined || kept.body.name !== self.name || kept.body.uuid !== self.uuid) {
      throw new Error(`"${printable(self.name)}" already has the name "${printable(newName)}" and this machine never renamed itself, so there is nothing to send again: nothing to change. To rename it, give another name`);
    }
    const verified = verifyRegistration(kept, { adminPublicKey: pin.adminPublicKey, now: o.now(), skewSeconds: DOCUMENT_SKEW_SECONDS, notBeforeLeewaySeconds: NOT_YET_VALID_LEEWAY_SECONDS });
    if (!verified.ok) {
      throw new Error(`the registration this machine signed for itself is no longer valid (${verified.reason}: ${verified.message}): rename it again under another name to issue a new one. Nothing was sent`);
    }
    // The kept registration is sent again only while it is still THE current one: not covered by a revocation installed since, not superseded by a later serial.
    if (revokedUpTo !== undefined && revokedUpTo >= kept.body.serial) {
      throw new Error(
        `the registration this machine signed for itself (serial ${kept.body.serial}) is covered by a revocation of this machine installed here (up to serial ${revokedUpTo}): it is not sent again. Nothing was sent. This machine should never be in the revocation list (revocations.json): find out who signed that list before anything else`,
      );
    }
    if (heldSerial > kept.body.serial) {
      throw new Error(
        `the registration this machine signed for itself (serial ${kept.body.serial}) is superseded by a later serial recorded here (${heldSerial}): it is not sent again. Nothing was sent. Rename this machine again under another name to issue and send a current registration`,
      );
    }
    signed = kept;
    resent = true;
    o.say(`"${printable(self.name)}" is already named "${printable(newName)}": sending the documents of the rename again (nothing is signed again, safe to repeat).\n`);
    o.say('Enter the admin passphrase to sign the documents, Ctrl-C to cancel.\n');
    key = await unlockAdminKey(configDir, o.prompt);
  } else {
    const planned = plan(o.now());
    if (!planned.ok) throw new Error(`${planned.message}. Nothing was signed`);
    o.say(
      [
        `Renaming this machine "${printable(self.name)}" (the admin machine)`,
        `  name          ${printable(self.name)} -> ${newName}`,
        `  uuid          ${self.uuid}`,
        `  serial        ${planned.body.serial} (above every registration of this machine its peers hold)`,
        `  registration  valid ${SELF_RENAME_VALIDITY_DAYS} days, ${expiryText(planned.body.validTo, o.now())}: it replaces every registration its peers hold (each was issued at its own approval, with its own expiry)`,
        `  trust         This also renews the trust of this machine on every peer until ${clockText(planned.body.validTo, o.now())} (${SELF_RENAME_VALIDITY_DAYS} days from now), whatever each peer held before`,
        '',
        '',
      ].join('\n'),
    );
    let answer: string;
    try {
      answer = await o.ask(`Rename "${printable(self.name)}" to "${newName}" (this also renews its trust on every peer until ${clockText(planned.body.validTo, o.now())})? [y/N] `);
    } catch (e) {
      if (e instanceof PromptTimeoutError) throw e;
      throw new Error(`no terminal to confirm the rename of "${printable(self.name)}": run \`machine admin rename ${o.reference} ${newName}\` in a terminal window. Nothing was signed`);
    }
    if (!/^\s*(y|yes)\s*$/i.test(answer)) throw new Error('not renamed: the rename was not confirmed. Nothing was signed');

    o.say('Enter the admin passphrase to sign the new registration, Ctrl-C to cancel.\n');
    key = await unlockAdminKey(configDir, o.prompt);
    // Dated AFTER the passphrase was typed: a slow prompt must not backdate the registration.
    const body = plan(o.now());
    if (!body.ok) throw new Error(`${body.message}. Nothing was signed`);
    signed = signRegistration(body.body, key.privateKeyPkcs8);
    // Applied HERE first, in one atomic write of the identity file (name, serial and the registration): the pair secrets, the keys and the peers are not touched.
    setMachineName(configDir, newName, signed.body.serial, signed);
    o.say(`[ok] this machine is now "${newName}" (registration serial ${signed.body.serial}).\n`);
    o.say(
      [
        'What changes and what does not:',
        '  - keys, pair secrets, open sessions, policies, network aliases and notice recipients do not change (they refer to this machine by its uuid and key)',
        `  - \`machine run ${printable(self.name)}\` and every other reference by the old name stop working, here and on every peer once it received the document: use "${newName}", the uuid or an alias`,
        '  - a peer that sleeps keeps the old name until it reads its inbox; it still trusts and reaches this machine meanwhile (same key, same pair secret)',
        '  - lines already written in the run log keep the old name; the audit log shows the current name',
        '  - the daemon running on this machine keeps the old name in its refusal messages and request notices until it restarts (a rename from the page takes effect there at once)',
        '',
        '',
      ].join('\n'),
    );
  }

  const access = adminRelayAccess(configDir, o.client);
  if (access === undefined) {
    o.say(
      `[warn] the rename was NOT distributed: this machine has no admin relay token, so its peers do not know the new name yet. ` +
        `Run \`machine admin login\` (confirm the request in the relay console), then \`${retryRename(newName)}\`\n`,
    );
    return { ...outcome(signed.body.serial, resent), distribution: undefined };
  }
  let report: DistributionReport;
  try {
    report = await distributeSelfRename(configDir, signed, { client: access.client, adminPrivateKeyPkcs8: key.privateKeyPkcs8, adminUuid: self.uuid, now: o.now, configDir, direct: directDeliveryFor(configDir, { now: o.now }) });
  } catch (e) {
    report = { delivered: 0, alreadyThere: 0, failures: [{ toUuid: self.uuid, toName: newName, kind: 'machine', id: undefined, message: (e as Error).message }], aborted: false, machines: 0 };
  }
  const formatted = formatDistribution(report, 'the rename', retryRename(newName));
  if (formatted.out) o.say(formatted.out);
  return { ...outcome(signed.body.serial, resent), distribution: { report, formatted } };
}
