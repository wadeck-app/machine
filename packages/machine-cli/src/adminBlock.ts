import { guardAdminTarget } from './adminTargetGuard.js';
import type { BlockedEntryView, DenyEdit, DenyEntry, Shell } from '@wadeck-app/machine-core';
import { blockedList, nextDenyBody, signPolicy } from '@wadeck-app/machine-core';
import type { Prompt } from './admin.js';
import { confirmYes, ConfirmRefusedError } from './confirmYes.js';
import { asLines, unlockAdminKeyRetry } from './passphraseRetry.js';
import { tryRestrictionOp } from './adminRestrictionOp.js';
import { policyAuditVia, type PolicyAuditWriter } from './policyAuditCli.js';
import { sendSignedPolicy } from './policySend.js';
import { adminEditBase, chooseTargetShell, policyPendingFile } from './adminAllow.js';
import { prepareEditBase, type PreparedBase, type SessionRunner } from './editBase.js';
import { expansionLines } from './allowText.js';
import { blockLine, buildBlockEntry, overlapLines, sizeLines, typedBlockSummary } from './blockText.js';
import { adminRelayAccess, type distributePolicy, type distributePolicyOp } from './distribute.js';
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
  /** Absent: the known platform of the target (said) or a failure, for `block`; every shell for `remove`. */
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
  /** Writes the audit line of a signed policy (default: the running daemon, or this process). */
  audit?: PolicyAuditWriter;
  /** Tests only: replaces the delivery of the signed policy. */
  distribute?: typeof distributePolicy;
  /** Tests only: replaces the delivery of a signed restriction op. */
  distributeOp?: typeof distributePolicyOp;
  /** Reads the policy of ANOTHER machine (connection, wake included): required for a target that is not this machine. */
  withSession?: SessionRunner;
}

export type BlockResult =
  | { kind: 'unchanged'; reason: 'already-blocked' | 'not-blocked' | 'bad-index' | 'ambiguous' }
  | { kind: 'signed-op'; uuid: string; name: string; opId: string; delivery: 'inbox' | 'direct' | 'offline'; failed: boolean; out: string }
  | { kind: 'signed'; uuid: string; name: string; version: number; blocked: BlockedEntryView[]; delivery: 'inbox' | 'direct' | 'installed' | 'file' | 'offline'; failed: boolean; out: string; /** The audit line of this signed policy could not be written (MACH-149): the policy IS signed and sent. */ auditWarning?: string };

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
  const base = adminEditBase(configDir, o.reference, o.now(), { deferRemote: true });
  const { pin, network, target, toSelf, nameOf } = base;
  let { current, source, notes } = base;
  const quotedName = `"${target.name}"`;
  if (toSelf && network.policyMode === 'local') {
    throw new Error(`this machine manages its own allow list (policy mode local): an admin signature would be refused here. Use \`machine policy block -- <command>\` on this machine, or \`machine policy delegate\` to give the list back to the admin first. Nothing was signed`);
  }
  guardAdminTarget({ configDir, target, toSelf, command: 'machine admin block', local: '`machine policy block -- <command>`', now: o.now(), warn: o.warn ?? o.say });
  const command = o.command as string;
  // Only an added block has a shell to choose; `remove` takes every shell unless --shell narrows it. The placeholder below is never read for `remove`.
  const shell: Shell = o.mode === 'block' ? chooseTargetShell(configDir, { verb: 'block', reference: o.reference, shell: o.shell, say: o.say, warn: o.warn }, target, toSelf) : (o.shell ?? 'sh');
  // A text or a reason that is wrong whatever the policy says is refused BEFORE the read and the passphrase (a text with <@name> needs the aliases of the policy: checked after).
  if (o.mode === 'block' && !command.includes('<@')) {
    nextDenyBody(undefined, { target: target.uuid, adminKeyId: pin.adminKeyId, now: o.now(), machineName: target.name }, { kind: 'block', entry: buildBlockEntry(command, shell, o.reason, []) });
  }
  // A block is a RESTRICTION: for a target known to hold ops it is one signed op with no read (hybrid decision); anything an op cannot carry goes on as a whole policy, said.
  let unreachable: string | undefined;
  if (o.mode === 'block' && !toSelf) {
    const attempt = await tryRestrictionOp(configDir, {
      reference: o.reference,
      target,
      adminKeyId: pin.adminKeyId,
      request: { kind: 'block', command, shell },
      unsupported: o.reason !== undefined ? '--reason is carried only by a whole policy (an op has no field for it)' : o.out !== undefined ? '--out writes a whole signed policy to a file' : undefined,
      verb: 'Block',
      prompt: o.prompt,
      ask: o.ask,
      say: o.say,
      warn: o.warn,
      detail: o.detail,
      now: o.now,
      client: o.client,
      withSession: o.withSession,
      distributeOp: o.distributeOp,
    });
    if (attempt.kind === 'signed-op') {
      return attempt;
    }
    unreachable = attempt.unreachable;
  }
  // ANOTHER machine: the base is the policy read from it (one unlock, also used to sign below), or, by an explicit choice, the last verified copy.
  let prepared: PreparedBase | undefined;
  if (!toSelf) {
    prepared = await prepareEditBase(configDir, { pin, target }, { withSession: o.withSession, prompt: o.prompt, ask: o.ask, say: o.say, detail: o.detail, now: o.now, ...(unreachable !== undefined ? { knownUnreachable: unreachable } : {}) });
    ({ current, source, notes } = prepared);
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
  // What is decided: one line per change. The machine is named by the question and by the delivery line; the rest is for the log.
  o.say(
    [
      ...edit.added.flatMap((e) => [`+ block ${blockLine(e)}`, ...expansionLines(e, aliases, '    ')]),
      ...edit.removed.flatMap((e) => [`- block ${blockLine(e)}`, ...expansionLines(e, aliases, '    ')]),
    ].join('\n') + '\n',
  );
  o.detail?.(`policy of "${target.name}" (${target.uuid}): version ${body.baseVersion} -> ${body.version} (edited from ${source}), ${(body.deny ?? []).length} block(s), ${body.defaults.length} default allow entr${body.defaults.length === 1 ? 'y' : 'ies'}; may be applied until ${clockText(body.notAfter, o.now())} (${relativeText(body.notAfter, o.now())})`);
  if (entry !== undefined) {
    const summary = typedBlockSummary(entry, aliases);
    if (summary.length > 0) {
      o.say(`${summary.join('\n')}\n\n`);
    }
    const overlap = overlapLines(edit.overlap, entry, nameOf, o.now());
    if (overlap.length > 0) {
      o.say(`${overlap.join('\n')}\n`);
    }
  } else {
    o.say(`${widensLine(quotedName)}\n`);
  }
  // The size is a fact for the log; a size warning (near the cap) is for the person.
  size.forEach((line, i) => (i === 0 ? o.detail?.(line) : o.say(`${line}\n`)));
  // An older build refuses the whole document and keeps its previous list: the delivery lines and the NOT in force line say what matters.
  o.detail?.(`this policy is version ${body.v}: ${quotedName} must run a build that knows the deny list, otherwise it refuses the document and its previous list stays in force: run \`machine cli update\` there first`);
  for (const n of notes) o.say(`${n}\n`);
  if (prepared?.fromNothing !== undefined) {
    o.say(`${prepared.fromNothing}\n`);
  }

  let confirmed: boolean;
  try {
    confirmed = await confirmYes(o.ask, `${o.mode === 'block' ? 'Block' : 'Remove the block of'} this on ${quotedName}: sign policy version ${body.version} and ${toSelf ? 'install it on this machine' : 'send it'}? [y/N] `);
  } catch (e) {
    if (e instanceof PromptTimeoutError || e instanceof ConfirmRefusedError) {
      throw e;
    }
    throw new Error(`no terminal to confirm the policy: run \`machine admin block ${o.reference} ...\` in a terminal window. Nothing was signed`);
  }
  if (!confirmed) {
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
    // A block that the target does not have yet protects nothing: said in one line, whatever the way the policy goes.
    notInForce: o.mode === 'block' ? `[warn] the block is NOT in force on ${quotedName} yet` : `[warn] the block is STILL in force on ${quotedName} until it has the policy`,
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
  return { kind: 'signed', uuid: target.uuid, name: target.name, version: body.version, blocked: blockedList(body), delivery, failed, out, ...auditWarning };
}
