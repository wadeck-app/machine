import {
  MAX_DENY_ENTRIES,
  SHELLS,
  commandTextProblem,
  denyReasonProblem,
  denyText,
  entryText,
  isTyped,
  isTypedDeny,
  matchDeny,
  policyBodyVersion,
  type DenyEntry,
  type DenyMatch,
  type Limits,
  type PolicyBody,
  type PolicyEntry,
  type Shell,
} from './policy.js';
import { inputEqual } from './inputDeclaration.js';
import { limitsEqual } from './lifetime.js';
import { canonicalEntry, parseEntryText, parseTemplate, placeholderShape, templateExamples, type EntryText } from './template.js';
import { TemplateError, type Platform } from './typedParams.js';

// Pure edit of a policy (no I/O, no signature): `machine admin allow` and `machine policy allow` build the next version from the current
// one, show the difference, and only then ask for the passphrase. The result is validated and signed by the caller (signPolicy).

/** Window in which the document may be applied (the same default as `admin sign-policy`). */
export const DEFAULT_APPLY_WINDOW_SECONDS = 7 * 24 * 3600;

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
  /** The key id of whoever signs: the admin key (mode admin) or the local policy key (mode local). Written in the `adminKeyId` field. */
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

const parsed = (entry: PolicyEntry): EntryText => (isTyped(entry) ? { kind: 'typed', template: parseTemplate(entry.template, entry.shell) } : { kind: 'exact', command: entry.command });
const canonicalOf = (entry: PolicyEntry): string => canonicalEntry(entry.shell, parsed(entry));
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
export function entryFromText(text: string, shell: Shell, limits?: Limits): PolicyEntry {
  const kind = parseEntryText(text, shell);
  const lifetime = limits === undefined ? {} : { limits };
  return kind.kind === 'exact' ? { shell, command: kind.command, ...lifetime } : { shell, template: kind.template.text, ...lifetime };
}

/** Refuses an entry that is not signable: an exact entry with an angle bracket, a template that does not parse. */
function assertSignable(entry: PolicyEntry): void {
  if (isTyped(entry)) {
    parseTemplate(entry.template, entry.shell);
    return;
  }
  // An incomplete placeholder shape throws its own plain message here; a complete placeholder would be read as typed by every reader.
  if (parseEntryText(entry.command, entry.shell).kind === 'typed') {
    throw new TemplateError(`an exact entry cannot hold a <label:type> placeholder (${JSON.stringify(entry.command)}): a reader would take it as a typed entry; write it as a typed entry (template)`);
  }
}

/** A command text that no Allow can ever write, with where the problem is and the words for its caller (decision 123). */
export interface UnallowableCommand {
  /** The text that makes it unallowable (cut at 40 characters), or the empty string when the problem is the length or the characters of the whole text. */
  fragment: string;
  /** 1-based character of the fragment in the command, 0 when there is no fragment. */
  position: number;
  /** 1-based space-separated word of the fragment, 0 when there is no fragment. */
  word: number;
  message: string;
}

const FRAGMENT_SHOWN = 40;

/**
 * Why the Allow of the admin refuses this command text whatever the admin does, or undefined. It runs the very checks of an Allow of the exact command
 * (`commandTextProblem`, then `assertSignable`), so the target and the Allow cannot disagree; only the admin's state (key, passphrase) is not looked at.
 */
export function unallowableCommand(shell: Shell, command: string): UnallowableCommand | undefined {
  const textProblem = commandTextProblem(command);
  if (textProblem !== undefined) {
    return { fragment: '', position: 0, word: 0, message: `this command can never be allowed (${textProblem}): nothing was held and nobody was asked; change the command` };
  }
  try {
    assertSignable({ shell, command });
    return undefined;
  } catch (e) {
    if (!(e instanceof TemplateError)) {
      throw e;
    }
    const shape = placeholderShape(command);
    if (shape === undefined) {
      return { fragment: '', position: 0, word: 0, message: `this command can never be allowed (${e.detail}): nothing was held and nobody was asked; change the command` };
    }
    const at = command.indexOf(shape);
    const shown = shape.length > FRAGMENT_SHOWN ? `${shape.slice(0, FRAGMENT_SHOWN)}...` : shape;
    const word = command.slice(0, at).split(' ').length;
    const message =
      `this command can never be allowed: word ${word} (character ${at + 1}) ${JSON.stringify(shown)} is an angle bracket text that is read as a typed parameter <label:type>, ` +
      'so no exact entry can hold it. Nothing was held and nobody was asked. Change the command so that it has no such angle bracket text (quoting does not hide it: the text is read as written; ' +
      'put the command in a script file on the target and run the script, whose own command line the admin can allow). If you meant a parameter, send its value instead and ask the admin ' +
      'for a typed entry (machine admin allow --help)';
    return { fragment: shown, position: at + 1, word, message };
  }
}

const PLATFORMS: readonly Platform[] = ['windows', 'posix'];

/** An independent copy of the deny list of a policy, or undefined when it has none (the field is omitted, never an empty list). */
const denyCopy = (current: Pick<PolicyBody, 'deny'> | undefined): DenyEntry[] | undefined =>
  current?.deny === undefined || current.deny.length === 0 ? undefined : (JSON.parse(JSON.stringify(current.deny)) as DenyEntry[]);
const denyField = (deny: DenyEntry[] | undefined): { deny?: DenyEntry[] } => (deny === undefined || deny.length === 0 ? {} : { deny });

/**
 * The deny entry that blocks this allow entry, or undefined. An exact entry is blocked when a deny matches its text; a typed entry when a deny matches one of
 * its accepted examples (a SAMPLE, not a proof: a typed allow can still allow values that no example reaches). Both platforms are tried: the stricter reading of
 * a value must not let a block be missed.
 */
function blockerOf(deny: Pick<PolicyBody, 'deny'> | undefined, entry: PolicyEntry): { hit: DenyMatch; sample: string } | undefined {
  if (deny?.deny === undefined || deny.deny.length === 0) return undefined;
  if (!isTyped(entry)) {
    for (const platform of PLATFORMS) {
      const hit = matchDeny(deny, { shell: entry.shell, command: entry.command }, platform);
      if (hit !== undefined) return { hit, sample: entry.command };
    }
    return undefined;
  }
  const template = parseTemplate(entry.template, entry.shell);
  for (const platform of PLATFORMS) {
    for (const sample of templateExamples(template, platform).accepted) {
      const hit = matchDeny(deny, { shell: entry.shell, command: sample }, platform);
      if (hit !== undefined) return { hit, sample };
    }
  }
  return undefined;
}

/** Refuses the allow of a command that the deny list blocks (deny-list.md, DL-7): an allow that can never run is a false sense of completion. */
function assertNotBlocked(current: Pick<PolicyBody, 'deny'> | undefined, entry: PolicyEntry, machineName: string | undefined): void {
  const found = blockerOf(current, entry);
  if (found === undefined) return;
  const name = machineName ?? '<machine>';
  const { hit, sample } = found;
  const why = hit.entry.reason === undefined ? '' : ` (reason: ${hit.entry.reason})`;
  const what = isTyped(entry) ? `${entry.shell} "${entry.template}" (for example "${sample}")` : `${entry.shell} "${entry.command}"`;
  throw new Error(
    `${what} is blocked on ${name} by deny entry #${hit.index} (${denyText(hit.entry)}${isTypedDeny(hit.entry) ? ', typed' : ''})${why}: remove the block first (machine admin block ${name} --remove --index ${hit.index}; on a machine that manages its own list: machine policy block --remove --index ${hit.index}). Nothing was signed`,
  );
}

/** The next version of the policy of `ctx.target`: version + 1, edited from the current version (0 when there is none). */
export function nextPolicyBody(current: PolicyBody | undefined, ctx: EditContext, change: PolicyChange): PolicyEdit {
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
  if (change.kind === 'allow') {
    assertSignable(change.entry);
    // A deny always beats an allow: an allow that a block makes useless is refused here, whoever asks (CLI, page, batch, renewal).
    assertNotBlocked(current, change.entry, ctx.machineName);
    // No own list yet: the allow creates one, seeded with the PERMANENT default entries so that the peer keeps what it could run until now.
    // An entry with limits is not copied: its counter belongs to the default list and is never carried to another scope.
    seededPeerList = fromDefaults;
    const base = fromDefaults ? edited.filter((e) => !hasLimits(e)) : edited;
    if (fromDefaults) {
      leftOut = edited.filter(hasLimits);
    }
    const wanted = canonicalOf(change.entry);
    const at = base.findIndex((e) => canonicalOf(e) === wanted);
    if (at >= 0) {
      const existing = base[at] as PolicyEntry;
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
    if (change.peer !== undefined && !hasOwn) return { changed: false, reason: 'not-allowed' };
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
    if (change.kind !== 'allow') return list;
    const { kept, dropped } = dropExpired(list, ctx.now, keep);
    prunedExpired += dropped.length;
    prunedEntries.push(...dropped);
    return kept;
  };
  const written = new Set<PolicyEntry>([...added, ...renewed.map((r) => r.after)]);
  const copy = JSON.parse(JSON.stringify(pruneList(next, written))) as PolicyEntry[];
  for (const peerId of Object.keys(peers)) {
    if (peerId !== change.peer) peers[peerId] = pruneList(peers[peerId] as PolicyEntry[]);
  }
  if (change.peer !== undefined) peers[change.peer] = copy;
  const base = current?.version ?? 0;
  const newDefaults = change.peer === undefined ? copy : (JSON.parse(JSON.stringify(pruneList(defaults))) as PolicyEntry[]);
  // Every constructor of a body keeps the deny list (DL-10): an editor that rebuilt the body without it would lift every block when the person only meant to allow or remove one entry.
  const deny = denyCopy(current);
  const body: PolicyBody = {
    // The lowest version that can hold the lists (typed or renewed entry: 2, input declaration: 3, deny list: 4): an exact-only policy stays readable by an older target.
    v: policyBodyVersion([newDefaults, ...Object.values(peers)], deny),
    target: ctx.target,
    version: base + 1,
    baseVersion: base,
    adminKeyId: ctx.adminKeyId,
    issuedAt: ctx.now,
    notBefore: ctx.now,
    notAfter: ctx.now + (ctx.windowSeconds ?? DEFAULT_APPLY_WINDOW_SECONDS),
    defaults: newDefaults,
    peers,
    ...denyField(deny),
  };
  return { changed: true, body, added, removed, renewed, peersWithOwnList: Object.keys(peers), seededPeerList, leftOut, prunedExpired, prunedEntries };
}

/** The most entries one list of a policy holds (policy.ts `assertPolicyBody`): a batch that would exceed it is refused before anything is signed. */
export const POLICY_MAX_ENTRIES_PER_LIST = 200;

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
export function nextPolicyBodyMany(current: PolicyBody | undefined, ctx: EditContext, entries: PolicyEntry[]): PolicyEditMany {
  if (entries.length === 0) {
    throw new Error('nothing to sign: give at least one entry');
  }
  let working = current;
  const added: PolicyEntry[] = [];
  const renewed: Array<{ before: PolicyEntry; after: PolicyEntry }> = [];
  const skipped: PolicyEntry[] = [];
  let peersWithOwnList: string[] = [];
  let prunedExpired = 0;
  const prunedEntries: PolicyEntry[] = [];
  for (const entry of entries) {
    const edit = nextPolicyBody(working, ctx, { kind: 'allow', entry });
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
  if (working === undefined || working === current) {
    return { changed: false, reason: 'already-allowed' };
  }
  if (working.defaults.length > POLICY_MAX_ENTRIES_PER_LIST) {
    throw new Error(`the list would hold ${working.defaults.length} entries and a policy list holds at most ${POLICY_MAX_ENTRIES_PER_LIST}: allow fewer requests at once, or remove entries first (machine allowed lists them). Nothing was signed`);
  }
  const base = current?.version ?? 0;
  return { changed: true, body: { ...working, version: base + 1, baseVersion: base }, added, renewed, skipped, peersWithOwnList, prunedExpired, prunedEntries };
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
  return {
    v: policyBodyVersion(lists, deny),
    target: ctx.target,
    version: current.version + 1,
    baseVersion: current.version,
    adminKeyId: ctx.adminKeyId,
    issuedAt: ctx.now,
    notBefore: ctx.now,
    notAfter: ctx.now + (ctx.windowSeconds ?? DEFAULT_APPLY_WINDOW_SECONDS),
    defaults,
    peers,
    ...denyField(deny),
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

/** A change of the deny list (deny-list.md): `block` adds an entry, `unblock` removes one by its 1-based place or by its text. */
export type DenyChange =
  | { kind: 'block'; entry: DenyEntry }
  | {
      kind: 'unblock';
      /** The text as shown (the command, or the template as signed), narrowed by `shell`. */
      command?: string;
      shell?: Shell;
      /** 1-based place in the deny list as shown; it wins over `command`. */
      index?: number;
    };

/** What a new block touches in the allow lists, for the signing review (DL-8). */
export interface DenyOverlap {
  /** Allow entries (of the default list or an own list: `list` is `defaults` or the peer UUID) that the new block now refuses. A typed allow is flagged by its accepted examples (a sample). */
  blockedAllows: Array<{ list: string; index: number; entry: PolicyEntry }>;
  /** The same text allowed under ANOTHER shell: it stays allowed, the block is per shell. */
  otherShells: Shell[];
}

export type DenyEdit =
  | { changed: false; reason: 'already-blocked' | 'not-blocked' | 'bad-index' }
  | { changed: false; reason: 'ambiguous'; candidates: Array<{ index: number; entry: DenyEntry }> }
  | { changed: true; body: PolicyBody; added: DenyEntry[]; removed: DenyEntry[]; overlap: DenyOverlap };

const denyAsEntry = (entry: DenyEntry): PolicyEntry => {
  const { reason: _reason, ...rest } = entry;
  return rest as PolicyEntry;
};

function denyOverlap(current: PolicyBody | undefined, entry: DenyEntry): DenyOverlap {
  const lists: Array<[string, PolicyEntry[]]> = [['defaults', current?.defaults ?? []], ...Object.entries(current?.peers ?? {})];
  const blockedAllows: DenyOverlap['blockedAllows'] = [];
  const otherShells = new Set<Shell>();
  const alone: Pick<PolicyBody, 'deny'> = { deny: [entry] };
  const text = denyText(entry);
  for (const [list, entries] of lists) {
    entries.forEach((allow, i) => {
      if (allow.shell !== entry.shell) {
        if (entryText(allow) === text && isTyped(allow) === isTypedDeny(entry)) otherShells.add(allow.shell);
        return;
      }
      if (blockerOf(alone, allow) !== undefined) blockedAllows.push({ list, index: i + 1, entry: allow });
    });
  }
  return { blockedAllows, otherShells: SHELLS.filter((s) => otherShells.has(s)) };
}

/**
 * The next version of the policy with one block added or removed (version + 1, edited from the current one). Adding AND removing need the signature of the
 * mode (hard rule 4): this function only builds the body. The allow lists are kept as they are; `overlap` tells what the new block touches.
 */
export function nextDenyBody(current: PolicyBody | undefined, ctx: EditContext, change: DenyChange): DenyEdit {
  if (current !== undefined && current.target !== ctx.target) {
    throw new Error(`the current policy is written for another machine (${current.target}), not for ${ctx.target}: it cannot be edited here`);
  }
  const list = current?.deny ?? [];
  const name = ctx.machineName ?? '<machine>';
  let next: DenyEntry[];
  let added: DenyEntry[] = [];
  let removed: DenyEntry[] = [];
  if (change.kind === 'block') {
    assertSignable(denyAsEntry(change.entry));
    if (change.entry.reason !== undefined) {
      const problem = denyReasonProblem(change.entry.reason);
      if (problem !== undefined) throw new Error(`the block of ${change.entry.shell} "${denyText(change.entry)}" is refused: ${problem}. Nothing was signed`);
    }
    const wanted = canonicalOf(denyAsEntry(change.entry));
    if (list.some((e) => canonicalOf(denyAsEntry(e)) === wanted)) return { changed: false, reason: 'already-blocked' };
    if (list.length >= MAX_DENY_ENTRIES) {
      throw new Error(`the deny list would hold ${list.length + 1} entries and holds at most ${MAX_DENY_ENTRIES}: remove a block first (machine admin block ${name} --remove), or cover several commands with one typed entry. Nothing was signed`);
    }
    added = [change.entry];
    next = [...list, change.entry];
  } else if (change.index !== undefined) {
    if (!Number.isInteger(change.index) || change.index < 1 || change.index > list.length) return { changed: false, reason: 'bad-index' };
    removed = [list[change.index - 1] as DenyEntry];
    next = list.filter((_, i) => i !== (change.index as number) - 1);
  } else {
    const found = list.flatMap((entry, i) => (denyText(entry) === change.command && (change.shell === undefined || entry.shell === change.shell) ? [{ index: i + 1, entry }] : []));
    if (found.length === 0) return { changed: false, reason: 'not-blocked' };
    if (found.length > 1) return { changed: false, reason: 'ambiguous', candidates: found };
    removed = [(found[0] as { entry: DenyEntry }).entry];
    next = list.filter((e) => e !== removed[0]);
  }
  const base = current?.version ?? 0;
  const defaults = current === undefined ? [] : (JSON.parse(JSON.stringify(current.defaults)) as PolicyEntry[]);
  const peers = current === undefined ? {} : (JSON.parse(JSON.stringify(current.peers)) as PolicyBody['peers']);
  const deny = JSON.parse(JSON.stringify(next)) as DenyEntry[];
  const body: PolicyBody = {
    v: policyBodyVersion([defaults, ...Object.values(peers)], deny),
    target: ctx.target,
    version: base + 1,
    baseVersion: base,
    adminKeyId: ctx.adminKeyId,
    issuedAt: ctx.now,
    notBefore: ctx.now,
    notAfter: ctx.now + (ctx.windowSeconds ?? DEFAULT_APPLY_WINDOW_SECONDS),
    defaults,
    peers,
    ...denyField(deny),
  };
  return { changed: true, body, added, removed, overlap: added.length === 0 ? { blockedAllows: [], otherShells: [] } : denyOverlap(current, added[0] as DenyEntry) };
}
