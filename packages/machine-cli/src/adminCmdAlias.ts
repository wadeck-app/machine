import { commandAliasView, nextCommandAliasBody, signPolicy, type CommandAliasEdit, type CommandAliasView } from '@wadeck-app/machine-core';
import { unlockAdminKey, type Prompt } from './admin.js';
import { adminEditBase, policyRecordFile, recordSignedPolicy } from './adminAllow.js';
import { sizeLines } from './blockText.js';
import { aliasApprovalLines, aliasChecks, aliasInUseMessage, aliasListLines } from './cmdAliasText.js';
import { adminMachineUuid, adminRelayAccess, distributePolicy, formatForCli, policyOfflineLine } from './distribute.js';
import { directDeliveryFor } from './directDelivery.js';
import { writeFileAtomic } from './fsutil.js';
import { clockText, relativeText } from './humanTime.js';
import { installPolicy } from './network.js';
import { PromptTimeoutError } from './prompt.js';
import type { RelayClient } from './relayClient.js';

// `machine admin cmd-alias` (command-aliases.md sections 5, 6, 7): the command aliases `<@name>` of ONE machine. A definition is part of the signed policy body, so every
// change (a new alias, a changed text, a removal) is a policy edit signed with the admin key: shown whole (old text, new text, EVERY entry that uses it with its full
// expansion before and after) BEFORE the question and the passphrase, then sent like `admin allow` does. `list` reads and prints, nothing is signed.

export interface CmdAliasOptions {
  reference: string;
  mode: 'set' | 'remove' | 'list';
  name?: string;
  /** `set`: the text, ONE argument, taken verbatim. */
  text?: string;
  /** Also write the signed policy to this file (the only delivery without an admin relay token). */
  out?: string;
  prompt: Prompt;
  /** Visible question; rejects without a terminal. */
  ask: (label: string) => Promise<string>;
  say: (text: string) => void;
  /** `out.detail`: where the technical facts of the distribution go (the command log). */
  detail?: (text: string) => void;
  /** Where the cause of a change that did nothing goes (stderr); `say` when absent. */
  warn?: (text: string) => void;
  /** Epoch seconds. */
  now: () => number;
  client?: RelayClient;
}

export type CmdAliasResult =
  | { kind: 'listed'; uuid: string; version: number; aliases: CommandAliasView[] }
  | { kind: 'unchanged'; reason: 'unchanged' | 'not-defined' | 'in-use' }
  | { kind: 'signed'; uuid: string; name: string; version: number; aliases: CommandAliasView[]; delivery: 'inbox' | 'direct' | 'installed' | 'file' | 'offline'; failed: boolean; out: string };

/** The cause of a change that did nothing, with the fix. `program`: the command family named in the text. */
export function unchangedAliasMessage(edit: Extract<CommandAliasEdit, { changed: false }>, name: string, where: string, list: string): string {
  switch (edit.reason) {
    case 'unchanged':
      return `<@${name}> is already defined on ${where} with this exact text: nothing to change, nothing was signed\n`;
    case 'not-defined':
      return `<@${name}> is not defined on ${where}: nothing to remove, nothing was signed. \`${list}\` shows the definitions\n`;
    case 'in-use':
      return '';
  }
}

export async function runCmdAlias(configDir: string, o: CmdAliasOptions): Promise<CmdAliasResult> {
  const { pin, network, target, toSelf, nameOf, current, source } = adminEditBase(configDir, o.reference, o.now());
  const quotedName = `"${target.name}"`;
  const list = `machine admin cmd-alias list ${o.reference}`;

  if (o.mode === 'list') {
    if (current === undefined) {
      o.say(`No policy is on record for ${quotedName}: no command alias is defined${toSelf ? '' : ' (only policies signed on this machine are on record)'}.\n  (no command alias)\n`);
      return { kind: 'listed', uuid: target.uuid, version: 0, aliases: [] };
    }
    const view = commandAliasView(current);
    o.say(`Command aliases on ${quotedName} (policy version ${current.version}, ${source}):\n${aliasListLines(view, '  ').join('\n')}\n`);
    return { kind: 'listed', uuid: target.uuid, version: current.version, aliases: view };
  }

  if (toSelf && network.policyMode === 'local') {
    throw new Error(`this machine manages its own allow list (policy mode local): an admin signature would be refused here. Use \`machine policy cmd-alias ${o.mode === 'remove' ? 'rm' : 'set'} ...\` on this machine, or \`machine policy delegate\` to give the list back to the admin first. Nothing was signed`);
  }
  const name = o.name as string;
  const edit = nextCommandAliasBody(current, { target: target.uuid, adminKeyId: pin.adminKeyId, now: o.now(), machineName: target.name }, o.mode === 'set' ? { kind: 'set', name, text: o.text as string } : { kind: 'remove', name });
  if (!edit.changed) {
    if (edit.reason === 'in-use') {
      throw new Error(aliasInUseMessage(name, edit.uses, target.name, 'machine admin', nameOf));
    }
    if (edit.reason === 'not-defined') throw new Error(unchangedAliasMessage(edit, name, quotedName, list).trimEnd());
    o.say(unchangedAliasMessage(edit, name, quotedName, list));
    return { kind: 'unchanged', reason: edit.reason };
  }

  // The safety checks of an Allow, on every typed entry that uses the alias, read after the change: a new text must not slip a program past them (T-143).
  const checks = aliasChecks(edit);
  if (checks.refusals.length > 0) throw new Error(checks.refusals.join('\n'));

  // No admin relay token: the policy goes straight to the target when it can be dialled, else it is signed, recorded and named as offline (relay-free.md section 10).
  const access = toSelf ? undefined : adminRelayAccess(configDir, o.client);
  const { body } = edit;
  const size = sizeLines(body, target.name);
  o.say(`Policy for ${quotedName} (${target.uuid}): version ${body.baseVersion} -> ${body.version} (edited from ${source})\n`);
  o.say(`${aliasApprovalLines(edit, target.name, nameOf).join('\n')}\n`);
  for (const warning of checks.warnings) o.say(warning);
  o.say(`  may be applied until ${clockText(body.notAfter, o.now())} (${relativeText(body.notAfter, o.now())})\n${size.join('\n')}\n`);
  if (body.v === 5) {
    o.say(`[info] this policy is version 5 (it holds command aliases): ${quotedName} must run a build that knows them, otherwise it refuses the whole document (unknown field "aliases") and keeps its previous list: run \`machine cli update\` there first\n`);
  }
  if (!toSelf && current === undefined) {
    o.say(`[info] no policy signed here for ${quotedName} on record: this assumes it has none (the new policy is version 1, edited from 0). If it already has a policy signed from another machine, it refuses this one with "policy changed, reload": see its version with \`machine status\` there\n`);
  }

  let answer: string;
  try {
    answer = await o.ask(`${o.mode === 'remove' ? 'Remove' : edit.before === undefined ? 'Define' : 'Change'} <@${name}> on ${quotedName}: sign policy version ${body.version} and ${toSelf ? 'install it on this machine' : 'send it'}? [y/N] `);
  } catch (e) {
    if (e instanceof PromptTimeoutError) throw e;
    throw new Error(`no terminal to confirm the policy: run \`machine admin cmd-alias ${o.mode === 'remove' ? 'rm' : 'set'} ${o.reference} ...\` in a terminal window. Nothing was signed`);
  }
  if (!/^\s*(y|yes)\s*$/i.test(answer)) throw new Error('not confirmed: the policy was not confirmed. Nothing was signed or sent');

  o.say('Enter the admin passphrase to sign this policy, Ctrl-C to cancel.\n');
  const pair = await unlockAdminKey(configDir, o.prompt);
  const signed = signPolicy(body, pair.privateKeyPkcs8);
  recordSignedPolicy(configDir, signed);

  let delivery: 'inbox' | 'direct' | 'installed' | 'file' | 'offline' = 'file';
  let failed = false;
  let out = '';
  if (o.out !== undefined) {
    writeFileAtomic(o.out, `${JSON.stringify(signed, null, 2)}\n`, 0o644);
    out += `[ok] signed policy written to ${o.out}\n`;
  }
  if (toSelf) {
    installPolicy(configDir, signed, { now: o.now() });
    delivery = 'installed';
    out += `[ok] policy version ${body.version} installed on this machine (it is the target): \`machine allowed ${target.name}\` shows it\n`;
  } else if (access !== undefined) {
    delivery = 'inbox';
    const report = await distributePolicy(signed, { client: access.client, adminPrivateKeyPkcs8: pair.privateKeyPkcs8, adminUuid: adminMachineUuid(configDir), now: o.now, configDir, direct: directDeliveryFor(configDir, { now: o.now }) });
    const retry = `machine admin distribute --policy ${o.out ?? policyRecordFile(configDir, target.uuid)}`;
    const formatted = formatForCli(report, 'the signed policy', retry, { configDir, detail: o.detail, deny: { denyPolicy: (body.deny ?? []).length > 0, machine: target.name } });
    failed = formatted.failed;
    out += formatted.out;
    const direct = (report.direct ?? []).some((d) => d.kind === 'policy');
    if (direct) delivery = 'direct';
    const offlineLine = policyOfflineLine(report, body.version, target.name);
    if (offlineLine !== undefined && !formatted.failed) delivery = 'offline';
    if (formatted.failed) out += formatted.err;
    else if (offlineLine !== undefined) out += offlineLine;
    else if (direct) out += `[ok] policy version ${body.version} is in force on "${target.name}" now.\n`;
    else out += `[ok] policy version ${body.version} is in the relay inbox of "${target.name}": its daemon installs it at its next inbox poll (within 60 s, or 5 s while it holds a request; the daemon must run there: \`machine startup enable\`).\n`;
  }
  o.say(out);
  return { kind: 'signed', uuid: target.uuid, name: target.name, version: body.version, aliases: commandAliasView(body), delivery, failed, out };
}
