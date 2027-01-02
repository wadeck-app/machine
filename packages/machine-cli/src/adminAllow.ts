import { guardAdminTarget } from './adminTargetGuard.js';
import { existsSync } from 'node:fs';
import { pendingNotice, readPolicyRecord, takeRecordNotices } from './policyRecord.js';
import { prepareEditBase, type PreparedBase, type SessionRunner } from './editBase.js';
import { blockedList, checkPolicySize, commandAliasView, commandForHint, type BlockedEntryView, type InputDeclaration, isTyped, nextPolicyBody, nextPolicyBodyPruneExpired, nextPolicyBodyRemoveMany, nextPolicyBodySetMaxEntries, entryText, parseTemplate, resolveMachineRef, resolveRunShell, resolveTargetShell, signPolicy, templateExamples, type LifetimeInput, type PolicyBody, type PolicyEdit, type PolicyEditEntries, type PolicyEntry, type Shell, type SignedPolicy, getErrorMessage, entryExpansion, hasAliasMarker, looksLikePlaceholder, OP_MAX_ITEMS, SHELLS, type OpItem } from '@wadeck-app/machine-core';
import { adminKeyFile, readAdminPin, type Prompt } from './admin.js';
import { confirmYes, ConfirmRefusedError } from './confirmYes.js';
import { asLines, unlockAdminKeyRetry } from './passphraseRetry.js';
import { tryRestrictionOp } from './adminRestrictionOp.js';
import { tryAllowOp } from './adminAllowOp.js';
import { policyAuditVia, type PolicyAuditWriter } from './policyAuditCli.js';
import { sendSignedPolicy } from './policySend.js';
import { blockedSection } from './blockText.js';
import { aliasListLines } from './cmdAliasText.js';
import { buildAllowEntry, entryLine, expansionLines, expandedText, inputSummary, platformOfShell, prunedLines, renewalLines, typedSummary } from './allowText.js';
import { refuseUnsafePathTokens, unsafeTypedWarnings } from './allowSafety.js';
import { adminRelayAccess, type distributePolicy, type distributePolicyOp } from './distribute.js';
import { ConnectionsError, readConnections } from './connectionsStore.js';
import { currentPolicyLayers, exportMachineInfo, installPolicy, loadNetwork } from './network.js';
import { ensureWritesCapability } from './opsCapabilityProbe.js';
import { entriesKeptByWrites } from './policyWrites.js';
import { clockText, relativeText } from './humanTime.js';
import { PromptTimeoutError } from './prompt.js';
import type { RelayClient } from './relayClient.js';
import { UnresolvedReferenceError } from './adminRevoke.js';
import { networkAliasMap } from './aliasesStore.js';
import { readOpsCapability, writesCapabilityOf } from './opsCapabilityStore.js';

// `machine admin allow` (decision 54): the next policy of ONE machine, built from the current one, shown as a difference, confirmed,
// signed with the admin passphrase and sent like `admin sign-policy` does. The admin signature, the human y/N and the
// compare-and-set of the target are untouched: nothing widens without them.

import { policyPendingFile } from './policyRecord.js';export { policiesDir, policyRecordFile, policyPendingFile, recordPending, recordInstalled, readPolicyRecord, readPendingPolicy } from './policyRecord.js';

export interface AllowOptions {
  reference: string;
  /** `prune`: sign the policy without its expired entries, no other change (`--prune-expired`). */
  mode: 'allow' | 'remove' | 'list' | 'prune' | 'max-entries';
  /** The command line (or the template), for `allow` and `remove`. */
  command?: string;
  /** `allow`: --times, --for or --until (permanent when none). */
  lifetime?: LifetimeInput;
  /** `allow --actor <name>`: the entry allows a MESSAGE to this actor, not a command run in a shell (MACH-331). */
  actor?: string;
  /** `allow --renew`: replace the entry even with the same limits; its counter starts again (hold-for-approval.md, "Renewal"). */
  renew?: boolean;
  /** `allow --stdin text|json --stdin-chars ...`: the input the entry accepts (decision 114), and the families the format added to what was typed. */
  input?: InputDeclaration;
  inputAdded?: readonly string[];
  /** `remove`: the 1-based place in the list shown by `machine allowed`, instead of the command. */
  index?: number;
  /** `remove`: several 1-based places in ONE signature (`--index 176,175,31`, MACH-256); the same list as `index`, which stays the single form. */
  indexes?: number[];
  /** `max-entries`: the new cap of one list (501 to 1000), or 500 for the default (`--max-entries <n>`, D-257-1). */
  maxEntries?: number;
  /** Absent: the known platform of the target (said) or a failure, for `allow`; every shell, for `remove`. */
  shell?: Shell;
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
  /** Reads the policy of ANOTHER machine (connection, wake included): required for a target that is not this machine (`withPeerSession` of the command). */
  withSession?: SessionRunner;
}

export type AllowResult =
  | { kind: 'listed'; uuid: string; version: number; blocked?: BlockedEntryView[] }
  | { kind: 'unchanged'; reason: 'already-allowed' | 'not-allowed' | 'bad-index' | 'ambiguous' | 'nothing-expired' | 'same-cap' }
  | { kind: 'signed-op'; uuid: string; name: string; opId: string; delivery: 'inbox' | 'direct' | 'offline'; failed: boolean; out: string }
  | { kind: 'signed'; uuid: string; name: string; version: number; delivery: 'inbox' | 'direct' | 'installed' | 'file' | 'offline'; failed: boolean; out: string; /** The audit line of this signed policy could not be written (MACH-149): the policy IS signed and sent. */ auditWarning?: string };

/**
 * The `machine run` that matches the entry just allowed (the shell is part of the exact entry, decision 71). `--shell` is left out only when it equals
 * the shell `run` picks on THIS machine: the default of that peer in connections.json, else the platform. A damaged connections.json is said (a
 * `[warn]`) and the hint keeps `--shell`, which is right whatever the file says.
 */
export function runHint(configDir: string, name: string, uuid: string, shell: Shell, command: string, say: (text: string) => void): string {
  let picked: Shell | undefined;
  try {
    picked = resolveRunShell({ peerDefault: readConnections(configDir).peers[uuid]?.shell, platform: process.platform }).shell;
  } catch (e) {
    if (!(e instanceof ConnectionsError)) {
      throw e;
    }
    say(`[warn] ${getErrorMessage(e)}: the command below names the shell explicitly\n`);
  }
  const quoted = commandForHint(command);
  if (picked === shell) {
    return `machine run ${name} -- ${quoted}`;
  }
  return `machine run ${name} --shell ${shell} -- ${quoted} (or make ${shell} the default for that machine: machine peer connect ${name} --shell ${shell})`;
}

/**
 * What `--remove` says when it did not change anything: the cause and the fix, with the matching entries and their number when several
 * share the text (`--index` takes it).
 */
export function unchangedMessage(edit: Extract<PolicyEdit, { changed: false }>, what: string, command: string | undefined, index: number | undefined, now: number, removeCommand: string): string {
  switch (edit.reason) {
    case 'already-allowed':
      return `already allowed on ${what}: ${command === undefined ? '' : JSON.stringify(command)}, with these limits. Nothing was signed. An entry that is used up or expired is renewed with --renew (the counter starts again), or with other limits\n`;
    case 'not-allowed':
      return `${command === undefined ? 'this entry' : JSON.stringify(command)} is not allowed on ${what}: nothing to remove, nothing was signed. \`machine allowed\` lists the entries with their number\n`;
    case 'bad-index':
      return `there is no entry number ${String(index)} in the list of ${what}: nothing to remove, nothing was signed. \`machine allowed\` lists the entries with their number\n`;
    case 'ambiguous':
      return `${JSON.stringify(command)} matches several entries of ${what}: nothing was signed. Say which one: add --shell <shell>, or ${removeCommand} --index <number> with one of:\n${edit.candidates.map((c) => `  #${c.index} ${entryLine(c.entry, now)}`).join('\n')}\n`;
  }
}

/**
 * `--remove --index 176,175,31`: the entries of the default list, named by their number, out in ONE version (machine-core `nextPolicyBodyRemoveMany`). The shell and the text of
 * every ref come from the very list the edit starts from, so nothing can have moved. A number past the end is said with the size of the list and the command that numbers it.
 */
function removeMany(current: PolicyBody | undefined, ctx: { target: string; adminKeyId: string; now: number; machineName?: string }, indexes: number[], name: string, reference: string): { kind: 'ok'; edit: PolicyEditEntries } | { kind: 'bad-index'; message: string } {
  const list = current?.defaults ?? [];
  const missing = indexes.filter((i) => i > list.length);
  if (current === undefined || missing.length > 0) {
    return { kind: 'bad-index', message: `there is no entry number ${missing.join(', ')} in the list of "${name}" (it holds ${list.length} ${list.length === 1 ? 'entry' : 'entries'}): nothing to remove, nothing was signed. \`machine admin allow ${reference} --list\` numbers the entries\n` };
  }
  return { kind: 'ok', edit: nextPolicyBodyRemoveMany(current, ctx, indexes.map((index) => ({ index, shell: (list[index - 1] as PolicyEntry).shell, text: entryText(list[index - 1] as PolicyEntry) }))) };
}

/**
 * The items of the restriction that removes what a whole-policy removal would have removed (MACH-381), on the default list only (`scope: list`, as the edit). A command
 * alias that matches no entry read still gives items for its expansion: the command may come from an allow signed without a read, which a read does not list.
 */
function removalItems(edit: PolicyEdit, command: string | undefined, shell: Shell | undefined, aliases: NonNullable<PolicyBody['aliases']>): OpItem[] {
  const item = (s: Shell, text: string, expanded: string): OpItem => ({ list: 'defaults', shell: s, text, action: 'remove', expanded, scope: 'list' });
  if (edit.changed) {
    return edit.removed.map((e) => item(e.shell, entryText(e), entryExpansion(e, aliases)?.text ?? entryText(e)));
  }
  if (edit.reason !== 'not-allowed' || command === undefined || !hasAliasMarker(command)) {
    return [];
  }
  return (shell === undefined ? SHELLS : [shell]).flatMap((s) => {
    const expanded = entryExpansion(looksLikePlaceholder(command) ? { template: command } : { command }, aliases)?.text;
    return expanded === undefined ? [] : [item(s, command, expanded)];
  });
}

/** What every edit of the policy of ONE machine starts from (`admin allow`, `admin block`): the admin key, the target, and the policy it is edited from. */
export interface AdminEditBase {
  pin: ReturnType<typeof readAdminPin>;
  network: ReturnType<typeof loadNetwork>;
  target: { uuid: string; name: string };
  toSelf: boolean;
  nameOf: (uuid: string) => string;
  /** The base of the edit: this machine's own policy when it is the target (authoritative), else the CACHE (the last policy the target is known to have installed; a signed-but-undelivered one is never a base). */
  current: PolicyBody | undefined;
  source: string;
  /** `[warn]` lines to say before the passphrase: a legacy record moved to pending (once), a signed policy still pending delivery. */
  notes: string[];
}

/**
 * `deferRemote`: an edit of ANOTHER machine does not read the copy held here (its base is the policy read from the machine, `prepareEditBase`): `current` is undefined and
 * `notes` empty until then. Displays (`--list`, `machine allowed`) keep the copy, labelled as what it is.
 */
export function adminEditBase(configDir: string, reference: string, now: number, options: { deferRemote?: boolean } = {}): AdminEditBase {
  if (!existsSync(adminKeyFile(configDir))) {
    throw new Error(`this machine has no admin key (${adminKeyFile(configDir)} does not exist): run this command on the machine that holds the admin key (\`machine setup <relay>\` creates it)`);
  }
  const pin = readAdminPin(configDir);
  const self = exportMachineInfo(configDir);
  const network = loadNetwork(configDir, now);
  const everyone = [{ uuid: self.uuid, name: self.name }, ...network.directory.machines()];
  const resolved = resolveMachineRef(reference, everyone, networkAliasMap(configDir));
  if (!resolved.ok) {
    throw new UnresolvedReferenceError(resolved.message);
  }
  const target = everyone.find((m) => m.uuid === resolved.uuid) as { uuid: string; name: string };
  const toSelf = target.uuid === self.uuid;
  const nameOf = (uuid: string): string => everyone.find((m) => m.uuid === uuid)?.name ?? uuid;
  if (!toSelf && options.deferRemote === true) {
    return { pin, network, target, toSelf, nameOf, current: undefined, source: 'not read yet', notes: [] };
  }
  return toSelf
    ? { pin, network, target, toSelf, nameOf, current: network.policy, source: 'installed on this machine', notes: [] }
    : remoteBase(configDir, pin, network, target, nameOf);
}

function remoteBase(configDir: string, pin: AdminEditBase['pin'], network: AdminEditBase['network'], target: { uuid: string; name: string }, nameOf: (uuid: string) => string): AdminEditBase {
  const cache = readPolicyRecord(configDir, target.uuid, pin.adminPublicKey);
  const pending = pendingNotice(configDir, target.uuid, target.name, pin.adminPublicKey, cache);
  const notes = [...takeRecordNotices(), ...(pending === undefined ? [] : [pending])];
  return { pin, network, target, toSelf: false, nameOf, current: cache?.body, source: 'the last one this machine knows installed there', notes };
}

/** A shell that cannot be chosen for the entry: `[fail] cause` and `Fix: fix` (out.fail); nothing was signed. */
export class ShellChoiceError extends Error {
  constructor(readonly cause: string, readonly fix: string) {
    super(`${cause}. Fix: ${fix}`);
    this.name = 'ShellChoiceError';
  }
}

/**
 * The shell of the entry `admin allow|block` adds for ANOTHER machine, through the one pure rule (machine-core targetShell.ts): `--shell`, else the known
 * platform of the target, else a failure; never the platform of this machine. What is said goes on `say`, a contradiction on `warn`.
 */
export function chooseTargetShell(configDir: string, o: { verb: 'allow' | 'block'; reference: string; shell?: Shell | undefined; say: (text: string) => void; warn?: ((text: string) => void) | undefined }, target: { uuid: string; name: string }, toSelf: boolean): Shell {
  let peerDefault: Shell | undefined;
  try {
    peerDefault = readConnections(configDir).peers[target.uuid]?.shell;
  } catch (e) {
    if (!(e instanceof ConnectionsError)) {
      throw e;
    }
    if (o.shell === undefined) {
      throw new ShellChoiceError(getErrorMessage(e), `repair that file (or remove it), or give the shell now: machine admin ${o.verb} ${o.reference} --shell <cmd|ps|sh|bash> -- <command>`);
    }
    (o.warn ?? o.say)(`[warn] ${getErrorMessage(e)}: the shell typed is used without being checked against the default of "${target.name}"\n`);
  }
  const r = resolveTargetShell({ verb: o.verb, reference: o.reference, targetName: target.name, toSelf, selfPlatform: process.platform, peerDefault, explicit: o.shell });
  if (!r.ok) {
    throw new ShellChoiceError(r.cause, r.fix);
  }
  if (r.said !== undefined) {
    o.say(`${r.said}\n`);
  }
  if (r.warn !== undefined) {
    (o.warn ?? o.say)(`[warn] ${r.warn}\n`);
  }
  return r.shell;
}

export async function runAllow(configDir: string, o: AllowOptions): Promise<AllowResult> {
  const base = adminEditBase(configDir, o.reference, o.now(), { deferRemote: o.mode !== 'list' });
  const { pin, network, target, toSelf, nameOf } = base;
  let { current, source, notes } = base;

  if (o.mode === 'list') {
    const shown = current;
    for (const n of notes) o.say(`${n}\n`);
    if (shown === undefined) {
      o.say(toSelf ? `Nothing is allowed on "${target.name}" yet: no policy is installed, so every command is refused.\n` : `This machine holds no copy of the policy of "${target.name}" (nothing it signed was confirmed installed there): what is allowed there is not known here. It may have one.\n`);
      return { kind: 'listed', uuid: target.uuid, version: 0 };
    }
    o.say(`Allowed on "${target.name}" (policy version ${shown.version}, ${source}):\n`);
    // The number is the place in the list: what `--remove --index <n>` takes.
    const numbered = (entries: PolicyEntry[], indent: string): string => entries.flatMap((e, i) => [`${indent}#${i + 1} ${entryLine(e, o.now())}`, ...expansionLines(e, shown.aliases, `${indent}    `)]).join('\n');
    o.say(shown.defaults.length === 0 ? '  (nothing by default)\n' : `${numbered(shown.defaults, '  ')}\n`);
    for (const [peer, entries] of Object.entries(shown.peers)) o.say(`  only for ${nameOf(peer)} (own list, it replaces the default):\n${numbered(entries, '    ')}\n`);
    // The blocks win over every allow above: shown after them (deny-list.md, section 5), then the size of the sealed document the next change is built from (DL-13).
    const blocked = blockedSection(shown, '  ');
    if (blocked.length > 0) {
      o.say(`${blocked.join('\n')}\n`);
    }
    if ((shown.aliases ?? []).length > 0) {
      o.say(`  Command aliases:\n${aliasListLines(commandAliasView(shown), '    ').join('\n')}\n`);
    }
    o.say(`  ${checkPolicySize(shown, target.name).line}\n`);
    return { kind: 'listed', uuid: target.uuid, version: shown.version, blocked: blockedList(shown) };
  }

  if (toSelf && network.policyMode === 'local') {
    throw new Error(`this machine manages its own allow list (policy mode local): an admin signature would be refused here. Use \`machine policy allow -- <command>\` on this machine (\`machine requests --full\` lists what waits), or \`machine policy delegate\` to give the list back to the admin first. Nothing was signed`);
  }
  guardAdminTarget({ configDir, target, toSelf, command: 'machine admin allow', local: '`machine policy allow -- <command>` for one command, `machine policy allow-set <set-id> --entries <numbers>` for a set', now: o.now(), warn: o.warn ?? o.say });
  const command = o.mode === 'prune' || o.mode === 'max-entries' ? '' : (o.command ?? '');
  // A removal is a RESTRICTION: for a target known to hold ops it is one signed op with no read (hybrid decision); anything an op cannot carry goes on as a whole policy, said.
  let unreachable: string | undefined;
  // MACH-381: an allow signed without a read is applied ON TOP of every later whole policy, so on a target that takes those a removal must be a restriction op too.
  let writesTarget = false;
  if (o.mode === 'remove' && !toSelf) {
    const attempt = await tryRestrictionOp(configDir, {
      reference: o.reference,
      target,
      adminKeyId: pin.adminKeyId,
      request: { kind: 'remove', command: o.command ?? '', shell: o.shell },
      unsupported: o.index !== undefined || o.indexes !== undefined ? '--index names an entry by its number in the list of the machine, which only a read of it gives' : o.out !== undefined ? '--out writes a whole signed policy to a file' : undefined,
      verb: 'Remove',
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
    writesTarget = writesCapabilityOf(configDir, target.uuid, target.name).capable;
    if (!writesTarget && unreachable === undefined && o.withSession !== undefined) {
      const capability = await ensureWritesCapability(configDir, { target, withSession: o.withSession, now: o.now() });
      writesTarget = capability.kind === 'capable';
      if (capability.kind === 'unreachable') {
        unreachable = capability.error;
      }
    }
    if (!writesTarget && unreachable !== undefined) {
      (o.warn ?? o.say)(`[warn] ${target.name} cannot be reached, so it is not known whether it holds allows signed without a read: a whole policy does not remove those. \`machine admin allow ${o.reference} --remove -- <command>\` (by text) removes them once ${target.name} was reached\n`);
    }
    if (writesTarget && o.out !== undefined) {
      const named = o.command === undefined ? '<command>' : commandForHint(o.command);
      throw new Error(`--out writes a whole policy, and a whole policy does not remove a command that "${target.name}" got from an allow signed without a read (it is applied on top): nothing was signed. Run \`machine admin allow ${o.reference} --remove -- ${named}\` (by text, without --out): it signs one restriction and sends it`);
    }
  }
  // Only an added entry has a shell to choose; `remove` takes every shell unless --shell narrows it. The placeholder below is never read for `remove`, `list`, `prune`.
  const shell: Shell = o.mode === 'allow' ? chooseTargetShell(configDir, { verb: 'allow', reference: o.reference, shell: o.shell, say: o.say, warn: o.warn }, target, toSelf) : (o.shell ?? 'sh');
  // A text or a lifetime that is wrong whatever the policy says is refused BEFORE the read and the passphrase (a text with <@name> needs the aliases of the policy: checked after).
  if (o.mode === 'allow' && !(o.command as string).includes('<@')) {
    buildAllowEntry(o.command as string, shell, o.lifetime ?? {}, o.now(), o.input, [], o.actor);
  }
  // An allow to a target KNOWN to take allows (MACH-239) is ONE signed op with no read (the date of signing orders it against every other write of that command); anything an op
  // cannot carry, or a target not known to take allows, goes on as a whole policy, with the cause and the fix said on the screen.
  if (o.mode === 'allow' && !toSelf) {
    const hasAlias = command.includes('<@');
    const attempt = await tryAllowOp(configDir, {
      reference: o.reference,
      target,
      adminKeyId: pin.adminKeyId,
      entry: hasAlias || o.actor !== undefined ? undefined : buildAllowEntry(command, shell, o.lifetime ?? {}, o.now(), o.input, []),
      unsupported: o.actor !== undefined ? 'an entry for an actor is signed with the whole policy' : o.renew === true ?'--renew replaces an entry that only a read of the machine shows' : o.out !== undefined ? '--out writes a whole signed policy to a file' : hasAlias ? 'the text names a command alias (<@name>): its expansion is in the policy of the machine, so it cannot be signed without reading it' : o.input !== undefined ? '--stdin replaces the input rule of an entry, and only a read of the machine shows whether that entry accepts only a field list' : undefined,
      prompt: o.prompt,
      ask: o.ask,
      say: o.say,
      warn: o.warn,
      detail: o.detail,
      inputAdded: o.inputAdded,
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
  // The entry is built (and every refusal of its text or lifetime said) before anything else happens.
  // Command aliases are those of the policy the entry is added to: the text is read, checked and shown AFTER expansion (command-aliases.md sections 3 and 5).
  const aliases = current?.aliases ?? [];
  const entry = o.mode === 'allow' ? buildAllowEntry(command, shell, o.lifetime ?? {}, o.now(), o.input, aliases, o.actor) : undefined;
  if (entry !== undefined) {
    refuseUnsafePathTokens(entry, aliases);
  }
  if (entry?.actor !== undefined) {
    o.say(`[info] the program of the actor "${entry.actor}" is a local setting of "${target.name}": its messages wait until \`machine actor set ${entry.actor} -- <program> [args]\` was run there\n`);
  }
  if (o.mode === 'allow' && command.includes('<@')) {
    o.say('[info] the text holds <@name>: in a terminal quote it as ONE argument (\'<@name> ...\'), because < and > are redirections for the shell\n');
  }
  // For a typed entry the `machine run` hint shows a command the validator accepts.
  const hintCommand = entry !== undefined && isTyped(entry) ? (templateExamples(parseTemplate(expandedText(entry, aliases) ?? entry.template, shell), platformOfShell(shell)).accepted[0] ?? command) : command;
  const editContext = { target: target.uuid, adminKeyId: pin.adminKeyId, now: o.now(), machineName: target.name };
  // `--prune-expired`: the same policy without the entries that can no longer run anything; nothing else changes (hard rule 4: nothing widens).
  const pruned = o.mode === 'prune' ? nextPolicyBodyPruneExpired(current, editContext) : undefined;
  if (pruned !== undefined && !pruned.changed) {
    o.say(`no expired entry in the policy of "${target.name}": nothing to remove, nothing was signed\n`);
    return { kind: 'unchanged', reason: 'nothing-expired' };
  }
  // `--max-entries <n>` (D-257-1): the same lists and blocks with another cap on a list; it grants no command by itself.
  const capEdit = o.mode === 'max-entries' ? nextPolicyBodySetMaxEntries(current, editContext, o.maxEntries as number) : undefined;
  if (capEdit !== undefined && !capEdit.changed) {
    o.say(`the cap of a list of "${target.name}" is already ${o.maxEntries as number}: nothing to sign, nothing was signed\n`);
    return { kind: 'unchanged', reason: 'same-cap' };
  }
  // `--remove --index 176,175,31` (MACH-256): the entries of the list read from the machine, taken out in ONE version. Numbers past the end are said, never skipped.
  const multi = o.mode === 'remove' && o.indexes !== undefined ? removeMany(current, editContext, o.indexes, target.name, o.reference) : undefined;
  if (multi !== undefined && multi.kind === 'bad-index') {
    (o.warn ?? o.say)(multi.message);
    return { kind: 'unchanged', reason: 'bad-index' };
  }
  const edit: PolicyEdit = capEdit?.changed === true
    ? { changed: true, body: capEdit.body, added: [], removed: [], renewed: [], peersWithOwnList: [], seededPeerList: false, leftOut: [], prunedExpired: 0, prunedEntries: [] }
    : multi !== undefined
    ? { changed: true, body: multi.edit.body, added: [], removed: multi.edit.removed, renewed: [], peersWithOwnList: multi.edit.peersWithOwnList, seededPeerList: false, leftOut: [], prunedExpired: 0, prunedEntries: [] }
    : pruned?.changed === true
    ? { changed: true, body: pruned.body, added: [], removed: [], renewed: [], peersWithOwnList: [], seededPeerList: false, leftOut: [], prunedExpired: pruned.prunedExpired, prunedEntries: pruned.removed }
    : nextPolicyBody(
    current,
    editContext,
    entry !== undefined ? { kind: 'allow', entry, ...(o.renew === true ? { renew: true } : {}) } : { kind: 'remove', ...(o.index !== undefined ? { index: o.index } : { command }), ...(o.shell !== undefined ? { shell: o.shell } : {}) },
  );
  if (writesTarget && prepared !== undefined) {
    const items = removalItems(edit, o.mode === 'remove' && o.index === undefined && o.indexes === undefined ? command : undefined, o.shell, aliases);
    if (items.length > OP_MAX_ITEMS) {
      throw new Error(`${items.length} entries to remove and one restriction holds at most ${OP_MAX_ITEMS}: nothing was signed. Name at most ${OP_MAX_ITEMS} in one --index, then run \`machine admin allow ${o.reference} --list\` again (the numbers move)`);
    }
    if (items.length > 0) {
      for (const n of notes) o.say(`${n}\n`);
      if (edit.changed && edit.peersWithOwnList.length > 0) {
        o.say(`[warn] these peers have their own list and are NOT affected by this change: ${edit.peersWithOwnList.map(nameOf).join(', ')}\n`);
      }
      const attempt = await tryRestrictionOp(configDir, {
        reference: o.reference,
        target,
        adminKeyId: pin.adminKeyId,
        request: { kind: 'remove', command, shell: o.shell },
        read: { items, pair: prepared.pair },
        verb: 'Remove',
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
    }
  }
  // MACH-381, this machine: the allow writes held here are known exactly, and no restriction op is signed for the machine that signs.
  if (toSelf && o.mode === 'remove' && edit.changed) {
    const { layers, who } = currentPolicyLayers(configDir, o.now());
    const kept = entriesKeptByWrites(configDir, layers, who, edit.body, edit.removed);
    if (kept.length > 0) {
      const runs = kept.map((e) => `\`machine admin allow ${target.name} --remove --shell ${e.shell} -- ${commandForHint(entryText(e))}\``).join(', ');
      throw new Error(`this removal would not work: this machine got ${kept.map((e) => JSON.stringify(entryText(e))).join(', ')} from an allow signed without a read, which is applied on top of any whole policy: nothing was signed. On another admin machine run ${runs}`);
    }
  }
  if (!edit.changed) {
    // A removal that changed nothing says why on stderr; a repeated allow (nothing to remove) stays on `say`.
    (edit.reason === 'already-allowed' ? o.say : (o.warn ?? o.say))(unchangedMessage(edit, `"${target.name}"`, o.index !== undefined ? undefined : command, o.index, o.now(), `machine admin allow ${o.reference} --remove`));
    return { kind: 'unchanged', reason: edit.reason };
  }

  // No admin relay token: the policy goes straight to the target when it can be dialled, else it is signed, recorded and named as offline (relay-free.md section 10).
  const access = toSelf ? undefined : adminRelayAccess(configDir, o.client);

  const { body } = edit;
  // What is decided, one line per change: the machine is named by the question below and by the delivery line. The rest is for the log.
  o.say(
    [
      ...edit.added.flatMap((e) => [`+ ${entryLine(e, o.now())}`, ...expansionLines(e, aliases, '    ')]),
      ...edit.removed.flatMap((e) => [`- ${entryLine(e, o.now())}`, ...expansionLines(e, aliases, '    ')]),
      ...renewalLines(edit.renewed, o.now()).map((l) => l.trimStart()),
      ...prunedLines(edit.prunedEntries, o.now()).map((l) => l.trimStart()),
      ...(capEdit?.changed === true ? [`~ cap of a list: ${capEdit.from} -> ${capEdit.to} entries`] : []),
    ].join('\n') + '\n',
  );
  o.detail?.(`policy of "${target.name}" (${target.uuid}): version ${body.baseVersion} -> ${body.version}, ${body.defaults.length} default entr${body.defaults.length === 1 ? 'y' : 'ies'}, may be applied until ${clockText(body.notAfter, o.now())} (${relativeText(body.notAfter, o.now())})`);
  // The summary of a typed entry and the cases a type cannot make safe come BEFORE the question and the passphrase.
  if (entry !== undefined) {
    const summary = typedSummary(entry, o.now(), aliases);
    if (summary.length > 0) {
      o.say(`${summary.join('\n')}\n\n`);
    }
    for (const warning of unsafeTypedWarnings(entry, aliases)) o.say(warning);
    if (entry.input !== undefined) {
      o.say(`${inputSummary(entry.input, o.inputAdded ?? []).join('\n')}\n\n`);
    }
  }
  // Over the old 16 KiB cap: it fits the relay, but a target on an older build refuses it (said before the passphrase).
  const sizeNote = checkPolicySize(body, target.name).olderBuildsNote;
  if (sizeNote !== undefined) {
    o.say(`${sizeNote}\n`);
  }
  // An older build refuses the whole document and keeps its previous list: said once, with the one fix.
  const needs = body.v === 5 ? 'command aliases' : body.v === 3 ? 'an input declaration' : body.v === 2 ? 'typed entries or a renewed entry' : undefined;
  if (needs !== undefined) {
    o.say(`[info] ${needs} need a recent build on "${target.name}": if it refuses this policy, run \`machine cli update\` there\n`);
  }
  if (body.v === 7) {
    o.say(`[info] a list cap above the default of 500 entries is policy version 7: an older build of "${target.name}" refuses the whole policy by name and keeps its previous list; if it does, run \`machine cli update\` there\n`);
  }
  if (capEdit?.changed === true) {
    const size = checkPolicySize(body, target.name);
    if (size.over) {
      throw new Error(`${size.error as string}. Nothing was signed`);
    }
    const total = body.defaults.length + Object.values(body.peers).reduce((n, list) => n + list.length, 0);
    // The cap is a ceiling, not room: the sealed document (64 KiB) is the real limit, and long entries reach it first.
    o.say(`[info] ${size.line}${total > 0 ? `; at this average of about ${Math.round(size.bytes / total)} bytes per entry about ${Math.floor(size.limit / (size.bytes / total))} entries fit one policy` : ''} (the cap is a ceiling: the 64 KiB document is the real limit)\n`);
    // What THIS machine knows of the build of the target: only a target that said it takes allow writes is known to be recent; nothing is inferred from silence.
    const known = toSelf ? undefined : readOpsCapability(configDir).targets[target.uuid];
    if (!toSelf && known?.writes !== true) {
      o.say(`[warn] nothing recorded here says that "${target.name}" runs a build that reads policy version 7${known === undefined ? '' : ` (it reported restriction level ${known.level}: ${known.level === 0 ? 'an older build, or a file system without hard links' : 'no allow writes'})`}: an older build refuses this policy by name and its previous list stays, so the cap is NOT in force there until it is updated: run \`machine cli update\` ON ${target.name} first (machine admin policy refresh ${o.reference} records what it answers)\n`);
    }
  }
  for (const n of notes) o.say(`${n}\n`);
  if (prepared?.fromNothing !== undefined) {
    o.say(`${prepared.fromNothing}\n`);
  }
  if (edit.peersWithOwnList.length > 0) {
    o.say(`[warn] these peers have their own list and are NOT affected by this change: ${edit.peersWithOwnList.map(nameOf).join(', ')}\n`);
  }

  let confirmed: boolean;
  try {
    confirmed = await confirmYes(o.ask, `${o.mode === 'max-entries' ? `Set the cap of a list to ${o.maxEntries as number}` : o.mode === 'allow' ? 'Allow this' : 'Remove this'} on "${target.name}": sign policy version ${body.version} and ${toSelf ? 'install it on this machine' : 'send it'}? [y/N] `);
  } catch (e) {
    if (e instanceof PromptTimeoutError || e instanceof ConfirmRefusedError) {
      throw e;
    }
    throw new Error(`no terminal to confirm the policy: run \`machine admin allow ${o.reference} ...\` in a terminal window. Nothing was signed`);
  }
  if (!confirmed) {
    throw new Error('not confirmed: the policy was not confirmed. Nothing was signed or sent');
  }

  const pair = prepared?.pair ?? (await unlockAdminKeyRetry(configDir, o.prompt, asLines(o.say)));
  o.say('Signing...\n');
  const signed = signPolicy(body, pair.privateKeyPkcs8);

  const then = o.mode !== 'allow' ? undefined : o.actor !== undefined ? `Then, from any machine: machine distribute --actor ${o.actor} -- ${commandForHint(hintCommand)}` : `Then: ${runHint(configDir, target.name, target.uuid, shell, hintCommand, o.say)}`;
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
    then,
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
  return { kind: 'signed', uuid: target.uuid, name: target.name, version: body.version, delivery, failed, out, ...auditWarning };
}
