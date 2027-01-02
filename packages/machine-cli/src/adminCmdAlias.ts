import { guardAdminTarget } from './adminTargetGuard.js';
import { commandAliasView, nextCommandAliasBody, signPolicy, type CommandAliasEdit, type CommandAliasView } from '@wadeck-app/machine-core';
import type { Prompt } from './admin.js';
import { asLines, unlockAdminKeyRetry } from './passphraseRetry.js';
import { policyAuditVia, type PolicyAuditWriter } from './policyAuditCli.js';
import { sendSignedPolicy } from './policySend.js';
import { adminEditBase, policyPendingFile } from './adminAllow.js';
import { prepareEditBase, type PreparedBase, type SessionRunner } from './editBase.js';
import { sizeLines } from './blockText.js';
import { aliasChangeLines, aliasChecks, aliasInUseMessage, aliasListLines } from './cmdAliasText.js';
import { adminRelayAccess, type distributePolicy } from './distribute.js';
import { clockText, relativeText } from './humanTime.js';
import { installPolicy } from './network.js';
import { writesCapabilityOf } from './opsCapabilityStore.js';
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
  /** Writes the audit line of a signed policy (default: the running daemon, or this process). */
  audit?: PolicyAuditWriter;
  /** Tests only: replaces the delivery of the signed policy. */
  distribute?: typeof distributePolicy;
  /** Reads the policy of ANOTHER machine (connection, wake included): required to change a target that is not this machine. */
  withSession?: SessionRunner;
}

export type CmdAliasResult =
  | { kind: 'listed'; uuid: string; version: number; aliases: CommandAliasView[] }
  | { kind: 'unchanged'; reason: 'unchanged' | 'not-defined' | 'in-use' }
  | { kind: 'signed'; uuid: string; name: string; version: number; aliases: CommandAliasView[]; delivery: 'inbox' | 'direct' | 'installed' | 'file' | 'offline'; failed: boolean; out: string; /** The audit line of this signed policy could not be written (MACH-149): the policy IS signed and sent. */ auditWarning?: string };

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
  const base = adminEditBase(configDir, o.reference, o.now(), { deferRemote: o.mode !== 'list' });
  const { pin, network, target, toSelf, nameOf } = base;
  let { current, source, notes } = base;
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
  guardAdminTarget({ configDir, target, toSelf, command: 'machine admin cmd-alias', local: '`machine policy cmd-alias set <name> "<text>"`', now: o.now(), warn: o.warn ?? o.say });
  const name = o.name as string;
  // ANOTHER machine: the base is the policy read from it (one unlock, also used to sign below), or, by an explicit choice, the last verified copy.
  let prepared: PreparedBase | undefined;
  if (!toSelf) {
    prepared = await prepareEditBase(configDir, { pin, target }, { withSession: o.withSession, prompt: o.prompt, ask: o.ask, say: o.say, detail: o.detail, now: o.now });
    ({ current, source, notes } = prepared);
  }
  const edit = nextCommandAliasBody(current, { target: target.uuid, adminKeyId: pin.adminKeyId, now: o.now(), machineName: target.name }, o.mode === 'set' ? { kind: 'set', name, text: o.text as string } : { kind: 'remove', name });
  if (!edit.changed) {
    if (edit.reason === 'in-use') {
      // MACH-382: on a target that takes writes, `admin allow --remove` sends a restriction: the command is refused but its entry stays, and keeps the alias in use.
      const stays = !toSelf && writesCapabilityOf(configDir, target.uuid, target.name).capable
        ? `\n${target.name} takes allows signed without a read: there \`admin allow --remove\` refuses the command but does not take its entry out of the signed policy. To take it out, sign a policy without it with \`machine admin sign-policy <draft.json>\`, then remove the alias`
        : '';
      throw new Error(`${aliasInUseMessage(name, edit.uses, target.name, 'machine admin', nameOf)}${stays}`);
    }
    if (edit.reason === 'not-defined') {
      throw new Error(unchangedAliasMessage(edit, name, quotedName, list).trimEnd());
    }
    o.say(unchangedAliasMessage(edit, name, quotedName, list));
    return { kind: 'unchanged', reason: edit.reason };
  }

  // The safety checks of an Allow, on every typed entry that uses the alias, read after the change: a new text must not slip a program past them (T-143).
  const checks = aliasChecks(edit);
  if (checks.refusals.length > 0) {
    throw new Error(checks.refusals.join('\n'));
  }

  // No admin relay token: the policy goes straight to the target when it can be dialled, else it is signed, recorded and named as offline (relay-free.md section 10).
  const access = toSelf ? undefined : adminRelayAccess(configDir, o.client);
  const { body } = edit;
  const size = sizeLines(body, target.name);
  // What is decided: one line for a new alias or a removal, the whole review for a changed text. The rest is for the log.
  o.say(`${aliasChangeLines(edit, target.name, nameOf).join('\n')}\n`);
  for (const warning of checks.warnings) o.say(warning);
  o.detail?.(`policy of ${quotedName} (${target.uuid}): version ${body.baseVersion} -> ${body.version} (edited from ${source}); may be applied until ${clockText(body.notAfter, o.now())} (${relativeText(body.notAfter, o.now())})`);
  size.forEach((line, i) => (i === 0 ? o.detail?.(line) : o.say(`${line}\n`)));
  o.detail?.(`this policy is version ${body.v} (it holds command aliases): ${quotedName} must run a build that knows them, otherwise it refuses the whole document (unknown field "aliases") and keeps its previous list: run \`machine cli update\` there first`);
  for (const n of notes) o.say(`${n}\n`);
  if (prepared?.fromNothing !== undefined) {
    o.say(`${prepared.fromNothing}\n`);
  }

  let answer: string;
  try {
    answer = await o.ask(`${o.mode === 'remove' ? 'Remove' : edit.before === undefined ? 'Define' : 'Change'} <@${name}> on ${quotedName}: sign policy version ${body.version} and ${toSelf ? 'install it on this machine' : 'send it'}? [y/N] `);
  } catch (e) {
    if (e instanceof PromptTimeoutError) {
      throw e;
    }
    throw new Error(`no terminal to confirm the policy: run \`machine admin cmd-alias ${o.mode === 'remove' ? 'rm' : 'set'} ${o.reference} ...\` in a terminal window. Nothing was signed`);
  }
  if (!/^\s*(y|yes)\s*$/i.test(answer)) {
    throw new Error('not confirmed: the policy was not confirmed. Nothing was signed or sent');
  }

  const pair = prepared?.pair ?? (await unlockAdminKeyRetry(configDir, o.prompt, asLines(o.say)));
  o.say('Signing...\n');
  const signed = signPolicy(body, pair.privateKeyPkcs8);

  const sent = await sendSignedPolicy({
    configDir,
    signed,
    previous: current,
    audit: o.audit ?? policyAuditVia({ configDir }),
    target,
    toSelf,
    access,
    adminPrivateKeyPkcs8: pair.privateKeyPkcs8,
    now: o.now,
    detail: o.detail,
    outFile: o.out,
    recordFile: policyPendingFile(configDir, target.uuid),
    ...(o.distribute !== undefined ? { distribute: o.distribute } : {}),
    install: () => installPolicy(configDir, signed, { now: o.now() }),
  });
  o.say(sent.out);
  if (sent.err !== '') {
    (o.warn ?? o.say)(sent.err);
  }
  const { delivery, failed } = sent;
  const auditWarning = sent.auditWarning === undefined ? {} : { auditWarning: sent.auditWarning };
  const out = sent.out + sent.err;
  return { kind: 'signed', uuid: target.uuid, name: target.name, version: body.version, aliases: commandAliasView(body), delivery, failed, out, ...auditWarning };
}
