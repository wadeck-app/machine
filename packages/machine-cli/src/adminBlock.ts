import type { BlockedEntryView, DenyEdit, DenyEntry, Shell } from '@wadeck-app/machine-core';
import { blockedList, nextDenyBody, signPolicy } from '@wadeck-app/machine-core';
import { unlockAdminKey, type Prompt } from './admin.js';
import { adminEditBase, policyRecordFile, recordSignedPolicy } from './adminAllow.js';
import { expansionLines } from './allowText.js';
import { blockLine, buildBlockEntry, overlapLines, sizeLines, typedBlockSummary } from './blockText.js';
import { adminMachineUuid, adminRelayAccess, distributePolicy, formatForCli, policyOfflineLine } from './distribute.js';
import { directDeliveryFor } from './directDelivery.js';
import { writeFileAtomic } from './fsutil.js';
import { clockText, relativeText } from './humanTime.js';
import { installPolicy } from './network.js';
import { PromptTimeoutError } from './prompt.js';
import type { RelayClient } from './relayClient.js';

// `machine admin block` (deny-list.md, DL-14): the next policy of ONE machine with a block added or removed, shown as a difference with the overlap (DL-8) and the size (DL-13),
// confirmed, signed with the admin passphrase and sent like `admin allow` does. Adding AND removing a block need this signature (hard rule 4): nothing is unsigned here.

export interface BlockOptions {
  reference: string;
  mode: 'block' | 'remove';
  /** The command line (or the template) to block, or to remove by its text. */
  command?: string;
  /** `remove`: the 1-based place in the list of blocks shown by `--list`, instead of the command. */
  index?: number;
  /** Absent: the platform of this machine (said) for `block`; every shell for `remove`. */
  shell?: Shell;
  /** The words of the admin, shown to the caller who is refused (printable ASCII, 1 to 120 characters). */
  reason?: string;
  /** Also write the signed policy to this file (the only delivery without an admin relay token). */
  out?: string;
  prompt: Prompt;
  /** Visible question; rejects without a terminal. */
  ask: (label: string) => Promise<string>;
  say: (text: string) => void;
  /** `out.detail`: where the technical facts of the distribution go (the command log). */
  detail?: (text: string) => void;
  /** Where the cause of a removal that changed nothing goes (stderr); `say` when absent. */
  warn?: (text: string) => void;
  /** Epoch seconds. */
  now: () => number;
  client?: RelayClient;
}

export type BlockResult =
  | { kind: 'unchanged'; reason: 'already-blocked' | 'not-blocked' | 'bad-index' | 'ambiguous' }
  | { kind: 'signed'; uuid: string; name: string; version: number; blocked: BlockedEntryView[]; delivery: 'inbox' | 'direct' | 'installed' | 'file' | 'offline'; failed: boolean; out: string };

/** What `--remove` and a repeated block say when nothing changed: the cause and the fix. `where` is the machine as named in the sentence, `list` the command that shows the numbers. */
export function unchangedBlockMessage(edit: Extract<DenyEdit, { changed: false }>, where: string, command: string | undefined, index: number | undefined, list: string, removeCommand: string): string {
  switch (edit.reason) {
    case 'already-blocked':
      return `already blocked on ${where}: ${command === undefined ? '' : JSON.stringify(command)}. Nothing was signed. \`${list}\` shows the blocks with their number\n`;
    case 'not-blocked':
      return `${command === undefined ? 'this block' : JSON.stringify(command)} is not blocked on ${where}: nothing to remove, nothing was signed. \`${list}\` shows the blocks with their number (a block is removed by its text as shown there, with --shell when the text is blocked under several shells)\n`;
    case 'bad-index':
      return `there is no block number ${String(index)} in the list of ${where}: nothing to remove, nothing was signed. \`${list}\` shows the blocks with their number\n`;
    case 'ambiguous':
      return `${JSON.stringify(command)} matches several blocks of ${where}: nothing was signed. Say which one: add --shell <shell>, or ${removeCommand} --index <number> with one of:\n${edit.candidates.map((c) => `  #${c.index} ${blockLine(c.entry)}`).join('\n')}\n`;
  }
}

/** What the person reads when a block is REMOVED: the list of what is widened is the block itself (hard rule 4: the signature is the proof it was wanted). */
export const widensLine = (where: string): string => `[warn] this WIDENS what ${where} can run: the commands the block stopped can run again as soon as an allow entry covers them. It needs your signature, like every change that widens rights`;

export async function runBlock(configDir: string, o: BlockOptions): Promise<BlockResult> {
  const { pin, network, target, toSelf, nameOf, current, source } = adminEditBase(configDir, o.reference, o.now());
  const quotedName = `"${target.name}"`;
  if (toSelf && network.policyMode === 'local') {
    throw new Error(`this machine manages its own allow list (policy mode local): an admin signature would be refused here. Use \`machine policy block -- <command>\` on this machine, or \`machine policy delegate\` to give the list back to the admin first. Nothing was signed`);
  }
  const command = o.command as string;
  const defaultShell: Shell = process.platform === 'win32' ? 'cmd' : 'sh';
  const shell = o.shell ?? defaultShell;
  if (o.mode === 'block' && o.shell === undefined) {
    o.say(`[info] shell "${shell}" chosen from this machine's platform (the platform of "${target.name}" is not known here): pass --shell cmd|ps|bash|sh if it differs; a block is per shell\n`);
  }
  // The entry is built (and every refusal of its text or reason said) before anything else happens.
  const aliases = current?.aliases ?? [];
  const entry: DenyEntry | undefined = o.mode === 'block' ? buildBlockEntry(command, shell, o.reason, aliases) : undefined;
  const edit = nextDenyBody(current, { target: target.uuid, adminKeyId: pin.adminKeyId, now: o.now(), machineName: target.name }, entry !== undefined ? { kind: 'block', entry } : { kind: 'unblock', ...(o.index !== undefined ? { index: o.index } : { command }), ...(o.shell !== undefined ? { shell: o.shell } : {}) });
  if (!edit.changed) {
    (edit.reason === 'already-blocked' ? o.say : (o.warn ?? o.say))(unchangedBlockMessage(edit, quotedName, o.index !== undefined ? undefined : command, o.index, `machine admin allow ${o.reference} --list`, `machine admin block ${o.reference} --remove`));
    return { kind: 'unchanged', reason: edit.reason };
  }

  // No admin relay token: the policy goes straight to the target when it can be dialled, else it is signed, recorded and named as offline (relay-free.md section 10).
  const access = toSelf ? undefined : adminRelayAccess(configDir, o.client);

  const { body } = edit;
  // Above the cap no document can be built: refused here, before the question and the passphrase.
  const size = sizeLines(body, target.name);
  o.say(
    [
      `Policy for "${target.name}" (${target.uuid}): version ${body.baseVersion} -> ${body.version} (edited from ${source})`,
      ...edit.added.flatMap((e) => [`  + block ${blockLine(e)}`, ...expansionLines(e, aliases, '      ')]),
      ...edit.removed.flatMap((e) => [`  - block ${blockLine(e)}`, ...expansionLines(e, aliases, '      ')]),
      `  ${(body.deny ?? []).length} block${(body.deny ?? []).length === 1 ? '' : 's'}, ${body.defaults.length} default allow entr${body.defaults.length === 1 ? 'y' : 'ies'} after this change; may be applied until ${clockText(body.notAfter, o.now())} (${relativeText(body.notAfter, o.now())})`,
      '',
    ].join('\n'),
  );
  if (entry !== undefined) {
    const summary = typedBlockSummary(entry, aliases);
    if (summary.length > 0) o.say(`${summary.join('\n')}\n\n`);
    o.say(`${overlapLines(edit.overlap, entry, nameOf, o.now()).join('\n')}\n`);
  } else {
    o.say(`${widensLine(quotedName)}\n`);
  }
  o.say(`${size.join('\n')}\n`);
  if (body.v === 4) {
    o.say(`[info] this policy is version 4 (it holds a block): ${quotedName} must run a build that knows the deny list, otherwise it refuses the document and its previous list stays in force: run \`machine cli update\` there first. The block is in force only once ${quotedName} has applied version ${body.version}\n`);
  }
  if (!toSelf && current === undefined) {
    o.say(`[info] no policy signed here for "${target.name}" on record: this assumes it has none (the new policy is version 1, edited from 0). If it already has a policy signed from another machine, it refuses this one with "policy changed, reload": see its version with \`machine status\` there\n`);
  }

  let answer: string;
  try {
    answer = await o.ask(`${o.mode === 'block' ? 'Block' : 'Remove the block of'} this on ${quotedName}: sign policy version ${body.version} and ${toSelf ? 'install it on this machine' : 'send it'}? [y/N] `);
  } catch (e) {
    if (e instanceof PromptTimeoutError) throw e;
    throw new Error(`no terminal to confirm the policy: run \`machine admin block ${o.reference} ...\` in a terminal window. Nothing was signed`);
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
    else if (offlineLine !== undefined) out += `${offlineLine.trimEnd()} The block is NOT in force there until then.\n`;
    else if (direct) out += `[ok] policy version ${body.version} is in force on "${target.name}" now.\n`;
    else out += `[ok] policy version ${body.version} is in the relay inbox of "${target.name}": its daemon installs it at its next inbox poll (within 60 s, or 5 s while it holds a request; the daemon must run there: \`machine startup enable\`). The block is NOT in force there until then.\n`;
  }
  o.say(out);
  return { kind: 'signed', uuid: target.uuid, name: target.name, version: body.version, blocked: blockedList(body), delivery, failed, out };
}
