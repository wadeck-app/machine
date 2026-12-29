import type { DenyEntry, Limits, PolicyBody, PolicyEntry } from '@wadeck-app/machine-core';
import { aliasNameProblem, aliasTableProblem, aliasTextProblem, expandAliases, type CommandAlias } from '@wadeck-app/machine-core/src/commandAlias.js';
import { aliasProgramProblem } from '@wadeck-app/machine-core/src/aliasProgram.js';
import { effectiveTable, newProposals, proposalConflictMessage, proposalConflicts } from '@wadeck-app/machine-core/src/aliasProposal.js';
import { POLICY_DEFAULT_MAX_ENTRIES_PER_LIST, POLICY_HARD_MAX_ENTRIES_PER_LIST, POLICY_MAX_WINDOW_SECONDS, assertPolicyBody } from './documents.js';
import { inputEqual } from '@wadeck-app/machine-core/src/inputDeclaration.js';
import { limitsEqual } from '@wadeck-app/machine-core/src/lifetime.js';
import { canonicalEntry, matchTemplate, parseEntryText, parseTemplate, templateExamples, type EntryText } from '@wadeck-app/machine-core/src/template.js';
import { TemplateError, type Platform } from '@wadeck-app/machine-core/src/typedParams.js';

// What `machine admin allow` does before and after the passphrase, for the page: the next version of a policy (a COPY of machine-core policyEdit.ts,
// kept line for line; policyEdit.test.ts proves it answers the same on fixed and random inputs). The inbox document that carries it is
// `sealedPolicyDocument` (documents.ts, sealed to the target, decision 78). The page computes the next body ITSELF from a base it verified: it never signs a body a backend wrote.

/** Window in which the document may be applied (the same default as `admin sign-policy`). */
export const DEFAULT_APPLY_WINDOW_SECONDS = 7 * 24 * 3600;

/** The window of a built policy: the caller one, at most 30 days (a longer one cannot be signed: said at build time, not at the signature). Copy of machine-core. */
function applyWindow(ctx: { windowSeconds?: number }): number {
  const window = ctx.windowSeconds ?? DEFAULT_APPLY_WINDOW_SECONDS;
  if (window > POLICY_MAX_WINDOW_SECONDS) {
    throw new Error(`policy: a window of ${Math.ceil(window / 86_400)} days is longer than the maximum of 30 days: use a window of at most 30 days`);
  }
  return window;
}

type Shell = PolicyEntry['shell'];

// The three helpers of machine-core policy.ts that this copy needs (that module reads node:crypto, so it cannot be imported in a browser).
const entryText = (entry: PolicyEntry): string => (entry.template !== undefined ? entry.template : (entry.command as string));
const isTyped = (entry: PolicyEntry): entry is Extract<PolicyEntry, { template: string }> => entry.template !== undefined;
const hasTypedEntry = (lists: PolicyEntry[][]): boolean => lists.some((list) => list.some(isTyped));
const hasInputEntry = (lists: PolicyEntry[][]): boolean => lists.some((list) => list.some((e) => e.input !== undefined));
/** machine-core `policyBodyVersion`: 1 exact entries, 2 a typed entry or a renewal, 3 an input declaration, 4 a non-empty deny list, 5 a non-empty table of command aliases. */
const policyBodyVersion = (lists: PolicyEntry[][], deny?: readonly DenyEntry[], aliases?: readonly CommandAlias[], extras: { maxEntriesPerList?: number | undefined } = {}): 1 | 2 | 3 | 4 | 5 | 7 =>
  extras.maxEntriesPerList !== undefined ? 7 : aliases !== undefined && aliases.length > 0 ? 5 : deny !== undefined && deny.length > 0 ? 4 : hasInputEntry(lists) ? 3 : hasTypedEntry(lists) || lists.some((list) => list.some((e) => e.limits?.renewals !== undefined)) ? 2 : 1;

const PLATFORMS: readonly Platform[] = ['windows', 'posix'];
const denyText = (entry: DenyEntry): string => (entry.template !== undefined ? entry.template : (entry.command as string));
/** An independent copy of the deny list of a policy, or undefined when it has none (the field is omitted, never an empty list). */
const denyCopy = (current: Pick<PolicyBody, 'deny'> | undefined): DenyEntry[] | undefined =>
  current?.deny === undefined || current.deny.length === 0 ? undefined : (JSON.parse(JSON.stringify(current.deny)) as DenyEntry[]);
const denyField = (deny: DenyEntry[] | undefined): { deny?: DenyEntry[] } => (deny === undefined || deny.length === 0 ? {} : { deny });
/** An independent copy of the command aliases of a policy, or undefined when it has none (the field is omitted, never an empty list). */
const aliasCopy = (current: Pick<PolicyBody, 'aliases'> | undefined): CommandAlias[] | undefined =>
  current?.aliases === undefined || current.aliases.length === 0 ? undefined : (JSON.parse(JSON.stringify(current.aliases)) as CommandAlias[]);
const aliasField = (aliases: CommandAlias[] | undefined): { aliases?: CommandAlias[] } => (aliases === undefined || aliases.length === 0 ? {} : { aliases });
/** Copies of machine-core policyEdit.ts: every constructor of a body keeps the per-list cap of the policy it edits (D-257-1). */
const capField = (current: Pick<PolicyBody, 'maxEntriesPerList' | 'actors'> | undefined): Pick<PolicyBody, 'maxEntriesPerList' | 'actors'> => ({
  ...(current?.maxEntriesPerList === undefined ? {} : { maxEntriesPerList: current.maxEntriesPerList }),
  // The actor definitions are kept by every constructor of a body (MACH-331).
  ...(current?.actors === undefined ? {} : { actors: JSON.parse(JSON.stringify(current.actors)) as NonNullable<PolicyBody['actors']> }),
});
const capExtras = (current: Pick<PolicyBody, 'maxEntriesPerList'> | undefined): { maxEntriesPerList?: number | undefined } => ({ maxEntriesPerList: current?.maxEntriesPerList });
export const entryCapOf = (body: { maxEntriesPerList?: number | undefined }): number => body.maxEntriesPerList ?? POLICY_DEFAULT_MAX_ENTRIES_PER_LIST;

/** Copy of machine-core `listCapMessage`, text for text: N, M, the command that raises the cap, the removal route, "Nothing was signed". */
export function listCapMessage(count: number, cap: number, machineName: string | undefined): string {
  const machine = machineName ?? '<machine>';
  const over = count - cap;
  const raise =
    cap >= POLICY_HARD_MAX_ENTRIES_PER_LIST
      ? `${cap} is already the maximum (one sealed policy document is limited to 64 KiB)`
      : `raise the cap with machine admin allow ${machine} --max-entries <n> (${cap + 1} to ${POLICY_HARD_MAX_ENTRIES_PER_LIST}; an older build of ${machine} refuses a policy that sets it: machine cli update there)`;
  return `the list would hold ${count} entries and a policy list holds at most ${cap}: ${raise}, or remove at least ${over} ${over === 1 ? 'entry' : 'entries'} in one signature (machine admin allow ${machine} --list numbers them, then machine admin allow ${machine} --remove --index <n>,<n>,... ; the Allowed page does the same by selection; --prune-expired drops the expired ones). Nothing was signed`;
}
const NO_ALIASES: readonly CommandAlias[] = [];

/**
 * The text of an entry after expansion of its command aliases (the text itself when it holds none). A TemplateError names the alias and the fix: every parse
 * below runs on this line, never on the pieces (command-aliases.md section 3). Copy of machine-core policyEdit.ts.
 */
function expandOrThrow(text: string, aliases: readonly CommandAlias[]): { text: string; uses: string[] } {
  const r = expandAliases(text, aliases);
  if (r.ok) {
    return r;
  }
  if (r.kind === 'unknown') {
    const alias = r.alias as string;
    throw new TemplateError(`unknown command alias <@${alias}>: define it first (machine admin cmd-alias set <machine> ${alias} "<text>"; on a machine that manages its own list: machine policy cmd-alias set ${alias} "<text>")`);
  }
  throw new TemplateError(r.rule);
}

/** machine-core `entryExpansion`: the line an entry (allow or deny) stands for, or undefined when it cannot be expanded (such an entry never matches). */
function entryExpansion(entry: { template?: string; command?: string }, aliases: readonly CommandAlias[] = NO_ALIASES): { text: string; uses: string[] } | undefined {
  const r = expandAliases(entry.template !== undefined ? entry.template : (entry.command as string), aliases);
  return r.ok ? { text: r.text, uses: r.uses } : undefined;
}

/** machine-core `matchDeny`: the FIRST deny entry that matches the request, with its 1-based place. */
function matchDeny(body: Pick<PolicyBody, 'deny' | 'aliases'>, request: { shell: Shell; command: string }, platform: Platform): { index: number; entry: DenyEntry } | undefined {
  // The request AND each block are expanded with the table of the body: an alias cannot slip past a block, whichever form either uses.
  const aliases = body.aliases ?? NO_ALIASES;
  const line = expandAliases(request.command, aliases);
  if (!line.ok) {
    return undefined;
  }
  const list = body.deny ?? [];
  for (let i = 0; i < list.length; i++) {
    const entry = list[i] as DenyEntry;
    if (entry.shell !== request.shell) {
      continue;
    }
    const expansion = entryExpansion(entry, aliases);
    if (expansion === undefined) {
      continue;
    }
    const hit = entry.template !== undefined ? matchTemplate(parseTemplate(expansion.text, entry.shell), line.text, platform).ok : expansion.text === line.text;
    if (hit) {
      return { index: i + 1, entry };
    }
  }
  return undefined;
}

/** machine-core `blockerOf`: the deny entry that blocks this allow entry (a typed entry: by its accepted examples, a sample), or undefined. */
function blockerOf(deny: Pick<PolicyBody, 'deny' | 'aliases'> | undefined, entry: PolicyEntry): { hit: { index: number; entry: DenyEntry }; sample: string } | undefined {
  if (deny?.deny === undefined || deny.deny.length === 0) {
    return undefined;
  }
  if (!isTyped(entry)) {
    for (const platform of PLATFORMS) {
      const hit = matchDeny(deny, { shell: entry.shell, command: entry.command as string }, platform);
      if (hit !== undefined) {
        return { hit, sample: entry.command as string };
      }
    }
    return undefined;
  }
  const template = parseTemplate(entryExpansion(entry, deny.aliases)?.text ?? entry.template, entry.shell);
  for (const platform of PLATFORMS) {
    for (const sample of templateExamples(template, platform).accepted) {
      const hit = matchDeny(deny, { shell: entry.shell, command: sample }, platform);
      if (hit !== undefined) {
        return { hit, sample };
      }
    }
  }
  return undefined;
}

/** machine-core `assertNotBlocked`, message for message: an allow that a block makes useless is refused (deny-list.md, DL-7). */
function assertNotBlocked(current: Pick<PolicyBody, 'deny' | 'aliases'> | undefined, entry: PolicyEntry, machineName: string | undefined): void {
  const found = blockerOf(current, entry);
  if (found === undefined) {
    return;
  }
  const name = machineName ?? '<machine>';
  const { hit, sample } = found;
  const why = hit.entry.reason === undefined ? '' : ` (reason: ${hit.entry.reason})`;
  const what = isTyped(entry) ? `${entry.shell} "${entry.template}" (for example "${sample}")` : `${entry.shell} "${entry.command as string}"`;
  throw new Error(
    `${what} is blocked on ${name} by deny entry #${hit.index} (${denyText(hit.entry)}${hit.entry.template !== undefined ? ', typed' : ''})${why}: remove the block first (machine admin block ${name} --remove --index ${hit.index}; on a machine that manages its own list: machine policy block --remove --index ${hit.index}). Nothing was signed`,
  );
}

/** `peer` (a machine UUID) edits the OWN list of that peer instead of the default list. */
export type PolicyChange =
  /**
   * `renew`: the Allow of an exhausted or expired entry (hold-for-approval.md, "Renewal"). The entry of the same shell and text is replaced even when its
   * limits are the same, and the generation `limits.renewals` goes up by one, so the counter of the replaced entry starts again.
   */
  | { kind: 'allow'; entry: PolicyEntry; peer?: string; renew?: boolean }
  /**
   * `command`: the text of the entry as shown by `machine allowed` (the command, or the template as signed), narrowed by `shell`.
   * `index`: the 1-based position in the edited list, as shown by `machine allowed`; it wins over `command`.
   */
  | { kind: 'remove'; command?: string; shell?: Shell; index?: number; peer?: string };

export interface EditContext {
  target: string;
  /** The key id of whoever signs: the admin key. Written in the `adminKeyId` field. */
  adminKeyId: string;
  /** Epoch seconds. */
  now: number;
  windowSeconds?: number;
  /** The name of the machine the policy is for: written in the messages that tell the person how to remove a block (absent: `<machine>`). */
  machineName?: string;
}

export type PolicyEdit =
  | { changed: false; reason: 'already-allowed' | 'not-allowed' | 'bad-index' }
  | { changed: false; reason: 'ambiguous'; candidates: Array<{ index: number; entry: PolicyEntry }> }
  | {
      changed: true;
      body: PolicyBody;
      added: PolicyEntry[];
      removed: PolicyEntry[];
      /** An allow of an entry that exists with other limits: its limits were replaced ("limits updated"). */
      renewed: Array<{ before: PolicyEntry; after: PolicyEntry }>;
      /** Peers that have their own list: a change of the default list does not apply to them. */
      peersWithOwnList: string[];
      /** An allow for a peer without own list created one, seeded with the permanent default entries (a peer with its own list uses ONLY that list). */
      seededPeerList: boolean;
      /** The default entries that have limits and were NOT copied into a new per-peer list: the peer loses them. */
      leftOut: PolicyEntry[];
      /** Expired entries dropped from the lists of this version (an allow only; a removal removes what was asked and nothing else). */
      prunedExpired: number;
      /** The entries behind `prunedExpired`, as they were (the default list or the edited list first, then the other lists): the person is told WHICH ones. */
      prunedEntries: PolicyEntry[];
    };

const parsed = (entry: PolicyEntry, aliases: readonly CommandAlias[] = []): EntryText => {
  const line = expandOrThrow(entryText(entry), aliases);
  return isTyped(entry) ? { kind: 'typed', template: parseTemplate(line.text, entry.shell) } : { kind: 'exact', command: line.text };
};
const canonicalOf = (entry: PolicyEntry, aliases: readonly CommandAlias[] = []): string => canonicalEntry(entry.shell, parsed(entry, aliases));
const withGeneration = (entry: PolicyEntry, renewals: number): PolicyEntry => {
  const { limits, ...rest } = entry;
  if (limits === undefined || (limits.maxCalls === undefined && limits.expiresAt === undefined)) {
    return rest as PolicyEntry;
  }
  return { ...rest, limits: { ...(limits.maxCalls !== undefined ? { maxCalls: limits.maxCalls } : {}), ...(limits.expiresAt !== undefined ? { expiresAt: limits.expiresAt } : {}), renewals } } as PolicyEntry;
};
/** An entry whose lifetime is over: the policy refuses it once `now` is past `limits.expiresAt` (policy.ts). A deny entry has no limits, so it never is. */
const isExpired = (entry: PolicyEntry, now: number): boolean => entry.limits?.expiresAt !== undefined && now > entry.limits.expiresAt;
/**
 * The entries of a list that are not expired, and the ones dropped. `keep` (by identity) are the entries this very edit writes: never dropped.
 * Dropping an expired entry only removes a right that no call can use any more, so it widens nothing (threat model, hard rule 4).
 */
function dropExpired(list: PolicyEntry[], now: number, keep?: ReadonlySet<PolicyEntry>): { kept: PolicyEntry[]; dropped: PolicyEntry[] } {
  const kept: PolicyEntry[] = [];
  const dropped: PolicyEntry[] = [];
  for (const e of list) (keep?.has(e) === true || !isExpired(e, now) ? kept : dropped).push(e);
  return { kept, dropped };
}
const hasLimits = (entry: PolicyEntry): boolean => entry.limits !== undefined && (entry.limits.maxCalls !== undefined || entry.limits.expiresAt !== undefined);

/**
 * The entry of a signing request. A text without angle bracket is an exact entry; a text with one must be a complete typed entry, otherwise
 * a TemplateError names the token (it is never kept as an exact entry).
 */
export function entryFromText(text: string, shell: Shell, limits?: Limits, aliases: readonly CommandAlias[] = []): PolicyEntry {
  // The kind (exact or typed) and the parse are those of the EXPANDED line; the entry keeps the text as written (the alias form is what is signed).
  const line = expandOrThrow(text, aliases);
  let kind: EntryText;
  try {
    kind = parseEntryText(line.text, shell);
  } catch (e) {
    // The token that fails may come from an alias text: say which one, and what the entry reads after expansion.
    if (e instanceof TemplateError && line.uses.length > 0) {
      throw new TemplateError(`${e.detail} (the entry reads ${JSON.stringify(line.text)} after expanding ${line.uses.map((n) => `<@${n}>`).join(', ')}: a typed entry cannot hold such text, use an exact entry or change the alias text)`);
    }
    throw e;
  }
  const lifetime = limits === undefined ? {} : { limits };
  return kind.kind === 'exact' ? { shell, command: text, ...lifetime } : { shell, template: text, ...lifetime };
}

/** Refuses an entry that is not signable: an exact entry with an angle bracket, a template that does not parse. */
function assertSignable(entry: PolicyEntry, aliases: readonly CommandAlias[] = []): void {
  const line = expandOrThrow(entryText(entry), aliases);
  const from = line.uses.length === 0 ? '' : ` (after expanding ${line.uses.map((n) => `<@${n}>`).join(', ')}: ${JSON.stringify(line.text)})`;
  if (isTyped(entry)) {
    try {
      parseTemplate(line.text, entry.shell);
    } catch (e) {
      if (e instanceof TemplateError && line.uses.length > 0) {
        throw new TemplateError(`${e.detail}${from}`);
      }
      throw e;
    }
    return;
  }
  const command = entry.command as string;
  // An incomplete placeholder shape throws its own plain message here; a complete placeholder would be read as typed by every reader.
  if (parseEntryText(line.text, entry.shell).kind === 'typed') {
    throw new TemplateError(`an exact entry cannot hold a <label:type> placeholder (${JSON.stringify(command)}${from}): a reader would take it as a typed entry; write it as a typed entry (template)`);
  }
}

/** The next version of the policy of `ctx.target`: version + 1, edited from the current version (0 when there is none). */
export function nextPolicyBody(current: PolicyBody | undefined, ctx: EditContext, change: PolicyChange, options: { skipCapCheck?: boolean } = {}): PolicyEdit {
  if (current !== undefined && current.target !== ctx.target) {
    throw new Error(`the current policy is written for another machine (${current.target}), not for ${ctx.target}: it cannot be edited here`);
  }
  const defaults = current?.defaults ?? [];
  const peers = current === undefined ? {} : (JSON.parse(JSON.stringify(current.peers)) as PolicyBody['peers']);
  const hasOwn = change.peer !== undefined && Object.hasOwn(peers, change.peer);
  const fromDefaults = change.peer !== undefined && !hasOwn;
  // The list that is edited: the own list of the peer, or the default list.
  const edited: PolicyEntry[] = change.peer === undefined ? defaults : hasOwn ? (peers[change.peer as string] as PolicyEntry[]) : defaults;
  let next: PolicyEntry[];
  let added: PolicyEntry[] = [];
  let removed: PolicyEntry[] = [];
  let renewed: Array<{ before: PolicyEntry; after: PolicyEntry }> = [];
  let seededPeerList = false;
  let leftOut: PolicyEntry[] = [];
  const aliasTable: readonly CommandAlias[] = current?.aliases ?? [];
  if (change.kind === 'allow') {
    assertSignable(change.entry, aliasTable);
    // A deny always beats an allow: an allow that a block makes useless is refused here, whoever asks (page, batch, renewal).
    assertNotBlocked(current, change.entry, ctx.machineName);
    // No own list yet: the allow creates one, seeded with the PERMANENT default entries so that the peer keeps what it could run until now.
    // An entry with limits is not copied: its counter belongs to the default list and is never carried to another scope.
    seededPeerList = fromDefaults;
    const base = fromDefaults ? edited.filter((e) => !hasLimits(e)) : edited;
    if (fromDefaults) {
      leftOut = edited.filter(hasLimits);
    }
    const wanted = canonicalOf(change.entry, aliasTable);
    const at = base.findIndex((e) => canonicalOf(e, aliasTable) === wanted);
    if (at >= 0) {
      const existing = base[at] as PolicyEntry;
      if (existing.actor !== change.entry.actor) {
        throw new Error(`the entry ${JSON.stringify(entryText(existing))} is allowed ${existing.actor === undefined ? 'as a command' : `for actor "${existing.actor}"`} and the new one ${change.entry.actor === undefined ? 'as a command' : `for actor "${change.entry.actor}"`}: nothing was signed. To change it, remove it first (machine admin allow <machine> --remove) then allow it`);
      }
      // Stdin flags and the declaration of a caller cannot say a field list: replacing the entry with them would widen it to any JSON, unseen.
      if (existing.input?.fields !== undefined && change.entry.input !== undefined && change.entry.input.fields === undefined) {
        throw new Error(`the entry ${JSON.stringify(entryText(existing))} accepts only a field list on stdin and the new one has none, which would accept more: nothing was signed. Send the manifest with "fields" again (machine batch-allow), or, to widen it on purpose, remove it first (machine admin allow <machine> --remove) then allow it`);
      }
      if (change.renew === true) {
        const after = withGeneration(change.entry, (existing.limits?.renewals ?? 0) + 1);
        renewed = [{ before: existing, after }];
        next = base.map((e, i) => (i === at ? after : e));
      } else if (limitsEqual(existing.limits, change.entry.limits) && inputEqual(existing.input, change.entry.input) && entryText(existing) === entryText(change.entry)) {
        return { changed: false, reason: 'already-allowed' };
      } else if (limitsEqual(existing.limits, change.entry.limits) && inputEqual(existing.input, change.entry.input)) {
        // Same entry, other labels only: nothing to sign.
        return { changed: false, reason: 'already-allowed' };
      } else {
        renewed = [{ before: existing, after: change.entry }];
        next = base.map((e, i) => (i === at ? change.entry : e));
      }
    } else {
      added = [change.entry];
      next = [...base, change.entry];
    }
  } else {
    if (change.peer !== undefined && !hasOwn) {
      return { changed: false, reason: 'not-allowed' };
    }
    if (change.index !== undefined) {
      if (!Number.isInteger(change.index) || change.index < 1 || change.index > edited.length) {
        return { changed: false, reason: 'bad-index' };
      }
      removed = [edited[change.index - 1] as PolicyEntry];
      next = edited.filter((_, i) => i !== (change.index as number) - 1);
    } else {
      const wanted = (e: PolicyEntry): boolean => entryText(e) === change.command && (change.shell === undefined || e.shell === change.shell);
      const found = edited.flatMap((entry, i) => (wanted(entry) ? [{ index: i + 1, entry }] : []));
      if (found.length === 0) {
        return { changed: false, reason: 'not-allowed' };
      }
      if (found.length > 1) {
        return { changed: false, reason: 'ambiguous', candidates: found };
      }
      removed = [(found[0] as { entry: PolicyEntry }).entry];
      next = edited.filter((e) => e !== removed[0]);
    }
  }
  // An allow drops the expired entries of every list BEFORE the size check of the document (the entries this edit writes stay).
  let prunedExpired = 0;
  const prunedEntries: PolicyEntry[] = [];
  const pruneList = (list: PolicyEntry[], keep?: ReadonlySet<PolicyEntry>): PolicyEntry[] => {
    if (change.kind !== 'allow') {
      return list;
    }
    const { kept, dropped } = dropExpired(list, ctx.now, keep);
    prunedExpired += dropped.length;
    prunedEntries.push(...dropped);
    return kept;
  };
  const written = new Set<PolicyEntry>([...added, ...renewed.map((r) => r.after)]);
  const copy = JSON.parse(JSON.stringify(pruneList(next, written))) as PolicyEntry[];
  for (const peerId of Object.keys(peers)) {
    if (peerId !== change.peer) {
      peers[peerId] = pruneList(peers[peerId] as PolicyEntry[]);
    }
  }
  if (change.peer !== undefined) {
    peers[change.peer] = copy;
  }
  // An allow that makes the edited list pass the cap of its policy is refused here, with the way out, not at the signature with a bare count.
  if (options.skipCapCheck !== true && change.kind === 'allow' && (added.length > 0 || renewed.length > 0) && copy.length > entryCapOf(current ?? {})) {
    throw new Error(listCapMessage(copy.length, entryCapOf(current ?? {}), ctx.machineName));
  }
  const base = current?.version ?? 0;
  const newDefaults = change.peer === undefined ? copy : (JSON.parse(JSON.stringify(pruneList(defaults))) as PolicyEntry[]);
  // Every constructor of a body keeps the deny list (DL-10).
  const deny = denyCopy(current);
  // Same rule for the command aliases (command-aliases.md section 2): a constructor that dropped them would leave every alias entry unresolvable.
  const aliases = aliasCopy(current);
  const body: PolicyBody = {
    // Version 2 only when a typed entry or a renewal generation exists, 4 when a deny list exists, 5 when command aliases exist: an exact-only policy stays readable by an older target.
    v: policyBodyVersion([newDefaults, ...Object.values(peers)], deny, aliases, capExtras(current)),
    target: ctx.target,
    version: base + 1,
    baseVersion: base,
    adminKeyId: ctx.adminKeyId,
    issuedAt: ctx.now,
    notBefore: ctx.now,
    notAfter: ctx.now + applyWindow(ctx),
    defaults: newDefaults,
    peers,
    ...denyField(deny),
    ...aliasField(aliases),
    ...capField(current),
  };
  return { changed: true, body, added, removed, renewed, peersWithOwnList: Object.keys(peers), seededPeerList, leftOut, prunedExpired, prunedEntries };
}

/** machine-core `withAddedAliases` (#388): the policy an edit starts from when definitions are added to its alias table; a name defined with another text refuses, the same text is no addition. */
export function withAddedAliases(current: PolicyBody | undefined, ctx: EditContext, add: readonly CommandAlias[] | undefined): { start: PolicyBody | undefined; added: CommandAlias[] } {
  const conflicts = proposalConflicts(add, current?.aliases);
  if (conflicts.length > 0) {
    throw new Error(`${conflicts.map((c) => proposalConflictMessage(c, ctx.machineName)).join(' | ')}. Nothing was signed`);
  }
  const added = newProposals(add, current?.aliases);
  if (added.length === 0) {
    return { start: current, added };
  }
  const table = effectiveTable(current?.aliases, added);
  const problem = aliasTableProblem(table);
  if (problem !== undefined) {
    throw new Error(`the command aliases of "${ctx.machineName ?? 'this machine'}" cannot take these definitions: ${problem}. Nothing was signed`);
  }
  const seed: PolicyBody = current ?? { v: 5, target: ctx.target, version: 0, baseVersion: 0, adminKeyId: ctx.adminKeyId, issuedAt: ctx.now, notBefore: ctx.now, notAfter: ctx.now + applyWindow(ctx), defaults: [], peers: {} };
  return { start: { ...seed, v: 5, aliases: table }, added };
}

/**
 * The DEFAULT cap of one list of a policy (machine-core policy.ts). The cap of a given policy is its `maxEntriesPerList` field (`entryCapOf`): a batch that would
 * exceed it is refused before anything is signed.
 */
export const POLICY_MAX_ENTRIES_PER_LIST = POLICY_DEFAULT_MAX_ENTRIES_PER_LIST;

export type PolicyEditMany =
  | { changed: false; reason: 'already-allowed' }
  | {
      changed: true;
      /** ONE version (current + 1) holding every entry that was new or renewed. */
      body: PolicyBody;
      added: PolicyEntry[];
      renewed: Array<{ before: PolicyEntry; after: PolicyEntry }>;
      /** Entries left out because the list already holds them (or an identical one given earlier in the same batch). */
      skipped: PolicyEntry[];
      /** The definitions this body ADDS to the table of command aliases (#388). */
      addedAliases: CommandAlias[];
      peersWithOwnList: string[];
      /** Expired entries dropped from the lists of this version. */
      prunedExpired: number;
      /** The entries behind `prunedExpired`. */
      prunedEntries: PolicyEntry[];
    };

/**
 * Several allows of the DEFAULT list in one version: the owner selects several requests and signs once. Entries are applied in order; one that is
 * already allowed (or a duplicate of an earlier one) is skipped; one the typed grammar refuses throws and nothing is built (no entry is signed without
 * the others). More entries than a list can hold throws with the numbers.
 */
export function nextPolicyBodyMany(current: PolicyBody | undefined, ctx: EditContext, entries: PolicyEntry[], addAliases?: readonly CommandAlias[]): PolicyEditMany {
  if (entries.length === 0 && (addAliases === undefined || addAliases.length === 0)) {
    throw new Error('nothing to sign: give at least one entry or one new alias definition');
  }
  // #388: the definitions the entries use travel in the SAME body (one signature). The edit starts from the policy WITH them, so every entry is checked against the table it is signed with.
  const { start, added: addedAliases } = withAddedAliases(current, ctx, addAliases);
  let working = start;
  const added: PolicyEntry[] = [];
  const renewed: Array<{ before: PolicyEntry; after: PolicyEntry }> = [];
  const skipped: PolicyEntry[] = [];
  let peersWithOwnList: string[] = [];
  let prunedExpired = 0;
  const prunedEntries: PolicyEntry[] = [];
  for (const entry of entries) {
    const edit = nextPolicyBody(working, ctx, { kind: 'allow', entry }, { skipCapCheck: true });
    if (!edit.changed) {
      skipped.push(entry);
      continue;
    }
    working = edit.body;
    added.push(...edit.added);
    renewed.push(...edit.renewed);
    peersWithOwnList = edit.peersWithOwnList;
    prunedExpired += edit.prunedExpired;
    prunedEntries.push(...edit.prunedEntries);
  }
  if (working === undefined || (working === start && addedAliases.length === 0)) {
    return { changed: false, reason: 'already-allowed' };
  }
  if (working.defaults.length > entryCapOf(working)) {
    throw new Error(listCapMessage(working.defaults.length, entryCapOf(working), ctx.machineName));
  }
  const base = current?.version ?? 0;
  return { changed: true, body: { ...working, version: base + 1, baseVersion: base }, added, renewed, skipped, addedAliases, peersWithOwnList, prunedExpired, prunedEntries };
}

/**
 * One entry of one list, named by its place (1-based, as `machine allowed` shows it) AND by what must be there (shell and text). The text is checked
 * against the list the edit starts from: a list that moved since the person read it is refused, never edited at the wrong place.
 */
export interface EntryRef {
  index: number;
  shell: Shell;
  /** The command, or the template of a typed entry, as signed. */
  text: string;
  /** A machine UUID: the own list of that peer. Absent: the default list. */
  peer?: string;
}

export interface PolicyEditEntries {
  /** ONE version (current + 1) holding every change. */
  body: PolicyBody;
  /** The entries as they were before a removal, in the order of the selection (de-duplicated). */
  removed: PolicyEntry[];
  /** A new lifetime only: the entry as it was, and as it is now (new limits, generation + 1). */
  renewed: Array<{ before: PolicyEntry; after: PolicyEntry }>;
  /** Peers whose own list is now EMPTY: the default list does not apply to them, so they may run nothing. */
  emptiedPeerLists: string[];
  /** The default list is now empty. */
  emptiedDefaults: boolean;
  peersWithOwnList: string[];
  /** Expired entries dropped from the lists of this version (a renewal only: a removal removes what was selected and nothing else). */
  prunedExpired: number;
  /** The entries behind `prunedExpired`. */
  prunedEntries: PolicyEntry[];
}

const MOVED = 'changed since it was read. Refresh the page and select the entries again. Nothing was signed';

/** The entries the references name, from the list they start from; throws (with the fix) when one is not where it was read. */
function resolveRefs(current: PolicyBody | undefined, ctx: EditContext, refs: EntryRef[]): Array<{ ref: EntryRef; entry: PolicyEntry }> {
  if (refs.length === 0) {
    throw new Error('nothing to sign: give at least one entry');
  }
  if (current === undefined) {
    throw new Error('this machine has no policy yet: there is nothing to edit. Nothing was signed');
  }
  if (current.target !== ctx.target) {
    throw new Error(`the current policy is written for another machine (${current.target}), not for ${ctx.target}: it cannot be edited here`);
  }
  const seen = new Set<string>();
  const resolved: Array<{ ref: EntryRef; entry: PolicyEntry }> = [];
  for (const ref of refs) {
    const where = ref.peer === undefined ? 'the default list' : `the own list of ${ref.peer}`;
    if (ref.peer !== undefined && !Object.hasOwn(current.peers, ref.peer)) {
      throw new Error(`${ref.peer} has no list of its own in this policy: the policy ${MOVED}`);
    }
    const list = ref.peer === undefined ? current.defaults : (current.peers[ref.peer] as PolicyEntry[]);
    if (!Number.isInteger(ref.index) || ref.index < 1 || ref.index > list.length) {
      throw new Error(`${where} has ${list.length} entries, there is no #${ref.index}: the list ${MOVED}`);
    }
    const entry = list[ref.index - 1] as PolicyEntry;
    if (entry.shell !== ref.shell || entryText(entry) !== ref.text) {
      throw new Error(`#${ref.index} of ${where} is no longer ${ref.shell} ${JSON.stringify(ref.text)}: the list ${MOVED}`);
    }
    const id = `${ref.peer ?? ''}:${ref.index}`;
    if (!seen.has(id)) {
      seen.add(id);
      resolved.push({ ref, entry });
    }
  }
  return resolved;
}

/** The next version built from lists already edited (the same fields, dates and policy version rule as nextPolicyBody). */
function editedBody(current: PolicyBody, ctx: EditContext, defaults: PolicyEntry[], peers: PolicyBody['peers']): PolicyBody {
  const lists = [defaults, ...Object.values(peers)];
  const deny = denyCopy(current);
  const aliases = aliasCopy(current);
  return {
    v: policyBodyVersion(lists, deny, aliases, capExtras(current)),
    target: ctx.target,
    version: current.version + 1,
    baseVersion: current.version,
    adminKeyId: ctx.adminKeyId,
    issuedAt: ctx.now,
    notBefore: ctx.now,
    notAfter: ctx.now + applyWindow(ctx),
    defaults,
    peers,
    ...denyField(deny),
    ...aliasField(aliases),
    ...capField(current),
  };
}

/**
 * Several entries removed in ONE version (the Allowed page: select rows, delete, sign once). The indexes are those of the list the edit starts from
 * (no shift between two removals of one list). An entry that is not where it was read throws with the fix; nothing is built. A removal only restricts.
 */
export function nextPolicyBodyRemoveMany(current: PolicyBody | undefined, ctx: EditContext, refs: EntryRef[]): PolicyEditEntries {
  const resolved = resolveRefs(current, ctx, refs);
  const base = current as PolicyBody;
  const without = (list: PolicyEntry[], peer: string | undefined): PolicyEntry[] => {
    const gone = new Set(resolved.filter((r) => r.ref.peer === peer).map((r) => r.ref.index));
    return (JSON.parse(JSON.stringify(list)) as PolicyEntry[]).filter((_, i) => !gone.has(i + 1));
  };
  const defaults = without(base.defaults, undefined);
  const peers = Object.fromEntries(Object.entries(base.peers).map(([peer, list]) => [peer, without(list, peer)])) as PolicyBody['peers'];
  const touched = new Set(resolved.map((r) => r.ref.peer).filter((p): p is string => p !== undefined));
  return {
    body: editedBody(base, ctx, defaults, peers),
    removed: resolved.map((r) => r.entry),
    renewed: [],
    emptiedPeerLists: [...touched].filter((p) => (peers[p] as PolicyEntry[]).length === 0),
    emptiedDefaults: resolved.some((r) => r.ref.peer === undefined) && defaults.length === 0,
    peersWithOwnList: Object.keys(peers),
    prunedExpired: 0,
    prunedEntries: [],
  };
}

/**
 * Several entries given a new lifetime in ONE version: each entry named is REPLACED by itself with the new limits (a renewal: its counter starts again,
 * `limits.renewals` goes up by one). `limits` undefined: permanent. A change that widens (longer, more calls, permanent) needs the same admin signature
 * as an Allow: the warning is the caller's to show, this function only builds the body.
 */
export function nextPolicyBodyRenewMany(current: PolicyBody | undefined, ctx: EditContext, refs: EntryRef[], limits: Limits | undefined): PolicyEditEntries {
  const resolved = resolveRefs(current, ctx, refs);
  const base = current as PolicyBody;
  for (const r of resolved) assertNotBlocked(base, r.entry, ctx.machineName);
  const renewed: Array<{ before: PolicyEntry; after: PolicyEntry }> = [];
  const replace = (list: PolicyEntry[], peer: string | undefined): PolicyEntry[] =>
    (JSON.parse(JSON.stringify(list)) as PolicyEntry[]).map((entry, i) => {
      const hit = resolved.find((r) => r.ref.peer === peer && r.ref.index === i + 1);
      if (hit === undefined) {
        return entry;
      }
      const { limits: _old, ...rest } = entry;
      const after = withGeneration({ ...rest, ...(limits === undefined ? {} : { limits: { ...limits } }) } as PolicyEntry, (hit.entry.limits?.renewals ?? 0) + 1);
      renewed.push({ before: hit.entry, after });
      return after;
    });
  const replaced = replace(base.defaults, undefined);
  const replacedPeers = Object.entries(base.peers).map(([peer, list]) => [peer, replace(list, peer)] as const);
  const renewedNow = new Set<PolicyEntry>(renewed.map((r) => r.after));
  // The expired entries that were not renewed are dropped BEFORE the size check; the renewed ones stay even when their new lifetime is already over.
  let prunedExpired = 0;
  const prunedEntries: PolicyEntry[] = [];
  const prune = (list: PolicyEntry[]): PolicyEntry[] => {
    const { kept, dropped } = dropExpired(list, ctx.now, renewedNow);
    prunedExpired += dropped.length;
    prunedEntries.push(...dropped);
    return kept;
  };
  const defaults = prune(replaced);
  const peers = Object.fromEntries(replacedPeers.map(([peer, list]) => [peer, prune(list)])) as PolicyBody['peers'];
  return { body: editedBody(base, ctx, defaults, peers), removed: [], renewed, emptiedPeerLists: [], emptiedDefaults: false, peersWithOwnList: Object.keys(peers), prunedExpired, prunedEntries };
}

export type PolicyPrune =
  | { changed: false; reason: 'nothing-expired' }
  | {
      changed: true;
      /** ONE version (current + 1): the same lists without their expired entries, the deny list untouched. */
      body: PolicyBody;
      /** The entries dropped, default list first, then each own list. */
      removed: PolicyEntry[];
      prunedExpired: number;
    };

/**
 * `machine admin allow <machine> --prune-expired`: the next version without the expired entries and no other change. It only removes rights that no call can
 * use any more (hard rule 4: nothing widens).
 */
export function nextPolicyBodyPruneExpired(current: PolicyBody | undefined, ctx: EditContext): PolicyPrune {
  if (current === undefined) {
    throw new Error('this machine has no policy yet: there is nothing to prune. Nothing was signed');
  }
  if (current.target !== ctx.target) {
    throw new Error(`the current policy is written for another machine (${current.target}), not for ${ctx.target}: it cannot be edited here`);
  }
  const removed: PolicyEntry[] = [];
  const prune = (list: PolicyEntry[]): PolicyEntry[] => {
    const { kept, dropped } = dropExpired(JSON.parse(JSON.stringify(list)) as PolicyEntry[], ctx.now);
    removed.push(...dropped);
    return kept;
  };
  const defaults = prune(current.defaults);
  const peers = Object.fromEntries(Object.entries(current.peers).map(([peer, list]) => [peer, prune(list)])) as PolicyBody['peers'];
  if (removed.length === 0) {
    return { changed: false, reason: 'nothing-expired' };
  }
  return { changed: true, body: editedBody(current, ctx, defaults, peers), removed, prunedExpired: removed.length };
}

/** A change of the command aliases (command-aliases.md section 6): `set` defines or redefines one, `remove` deletes an UNUSED one. */
export type CommandAliasChange = { kind: 'set'; name: string; text: string } | { kind: 'remove'; name: string };

/** One place where an alias is used: an entry of a list (`defaults`, a peer UUID) or of the deny list (`deny`), with its full expansion before and after the change. */
export interface CommandAliasUse {
  /** `defaults`, a machine UUID (its own list) or `deny`. */
  list: string;
  /** 1-based place in that list, as `machine allowed` shows it. */
  index: number;
  shell: Shell;
  typed: boolean;
  /** The entry as signed (alias form). */
  text: string;
  /** The full line the entry stands for under the current table. */
  before: string;
  /** The full line under the table of the new document (absent for a removal). */
  after?: string;
}

export type CommandAliasEdit =
  | { changed: false; reason: 'unchanged' | 'not-defined' }
  | { changed: false; reason: 'in-use'; uses: CommandAliasUse[] }
  | {
      changed: true;
      body: PolicyBody;
      name: string;
      before?: string;
      after?: string;
      uses: CommandAliasUse[];
      widens: boolean;
    };

/** machine-core `commandAliasUses`: every entry (allow lists, then the deny list) that uses `name` under `table`, with its expansion under `table` and, when given, under `next`. */
export function commandAliasUses(body: Pick<PolicyBody, 'defaults' | 'peers' | 'deny'> | undefined, name: string, table: readonly CommandAlias[], next?: readonly CommandAlias[]): CommandAliasUse[] {
  const out: CommandAliasUse[] = [];
  const lists: Array<[string, Array<PolicyEntry | DenyEntry>]> = [['defaults', body?.defaults ?? []], ...Object.entries(body?.peers ?? {}), ['deny', body?.deny ?? []]];
  for (const [list, entries] of lists) {
    entries.forEach((entry, i) => {
      const now = entryExpansion(entry, table);
      if (now === undefined || !now.uses.includes(name)) {
        return;
      }
      const after = next === undefined ? undefined : (entryExpansion(entry, next)?.text ?? '');
      out.push({
        list,
        index: i + 1,
        shell: entry.shell,
        typed: entry.template !== undefined,
        text: entry.template !== undefined ? entry.template : (entry.command as string),
        before: now.text,
        ...(after === undefined ? {} : { after }),
      });
    });
  }
  return out;
}

/** machine-core `nextCommandAliasBody`: the next version of the policy with one command alias defined, changed or removed (read back with the strict reader). */
export function nextCommandAliasBody(current: PolicyBody | undefined, ctx: EditContext, change: CommandAliasChange): CommandAliasEdit {
  if (current !== undefined && current.target !== ctx.target) {
    throw new Error(`the current policy is written for another machine (${current.target}), not for ${ctx.target}: it cannot be edited here`);
  }
  const table = current?.aliases ?? [];
  const existing = table.find((a) => a.name === change.name);
  let next: CommandAlias[];
  if (change.kind === 'set') {
    const problem = aliasNameProblem(change.name) ?? aliasTextProblem(change.text) ?? aliasProgramProblem(change.text);
    if (problem !== undefined) {
      throw new Error(`the command alias <@${change.name}> is refused: ${problem}. Nothing was signed`);
    }
    if (existing?.text === change.text) {
      return { changed: false, reason: 'unchanged' };
    }
    next = [...table.filter((a) => a.name !== change.name), { name: change.name, text: change.text }].sort((a, b) => (a.name < b.name ? -1 : 1));
  } else {
    if (existing === undefined) {
      return { changed: false, reason: 'not-defined' };
    }
    const used = commandAliasUses(current, change.name, table);
    if (used.length > 0) {
      return { changed: false, reason: 'in-use', uses: used };
    }
    next = table.filter((a) => a.name !== change.name);
  }
  const base = current?.version ?? 0;
  const defaults = current === undefined ? [] : (JSON.parse(JSON.stringify(current.defaults)) as PolicyEntry[]);
  const peers = current === undefined ? {} : (JSON.parse(JSON.stringify(current.peers)) as PolicyBody['peers']);
  const deny = denyCopy(current);
  const aliases = next.length === 0 ? undefined : next;
  const body: PolicyBody = {
    v: policyBodyVersion([defaults, ...Object.values(peers)], deny, aliases, capExtras(current)),
    target: ctx.target,
    version: base + 1,
    baseVersion: base,
    adminKeyId: ctx.adminKeyId,
    issuedAt: ctx.now,
    notBefore: ctx.now,
    notAfter: ctx.now + applyWindow(ctx),
    defaults,
    peers,
    ...denyField(deny),
    ...aliasField(aliases),
    ...capField(current),
  };
  try {
    assertPolicyBody(body);
  } catch (e) {
    throw new Error(`the command alias <@${change.name}> cannot be ${change.kind === 'set' ? 'set to this text' : 'removed'}: ${(e as Error).message.replace(/^policy: /, '')}. Nothing was signed`);
  }
  const uses = change.kind === 'set' ? commandAliasUses(current, change.name, table, next) : [];
  return {
    changed: true,
    body,
    name: change.name,
    ...(existing === undefined ? {} : { before: existing.text }),
    ...(change.kind === 'set' ? { after: change.text } : {}),
    uses,
    widens: change.kind === 'set' && existing !== undefined && uses.length > 0,
  };
}
