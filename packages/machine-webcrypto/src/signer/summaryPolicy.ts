import type { PolicyBody, PolicyEntry } from '@wadeck-app/machine-core';
import { describeInput } from '@wadeck-app/machine-core/src/inputDeclaration.js';
import { describeLimits } from '@wadeck-app/machine-core/src/lifetime.js';
import { describePlaceholder, splitTypedText } from '@wadeck-app/machine-core/src/placeholderText.js';
import { DEFAULT_MAX_ITEMS, SummaryBuilder, esc, iso, plural, type Summary, type SummaryOptions, type SummarySegment } from './summaryTypes.js';
import { POLICY_DOMAIN } from '../documents.js';
import { canonicalize, type Json } from '../canonical.js';
import { expandAliases, hasAliasMarker, type CommandAlias } from '@wadeck-app/machine-core/src/commandAlias.js';
import { actorEntryText } from '@wadeck-app/machine-core/src/actorDefinition.js';

// policy/v1: without a baseline, the whole resulting allow list, entry by entry. The signer has no trusted previous version, so it never claims a difference: every allowed
// command is shown as granted (spec 4.2 and review M8: the full list, no diff against a page-supplied base). With a baseline the caller signed and verified itself (spec section 18), only what
// is added widens; what is unchanged or removed is listed apart. An entry is the same only if its canonical JSON is the same (a longer lifetime or another input is a new entry).

type DenyEntry = NonNullable<PolicyBody['deny']>[number];

const commandsOf = (n: number): string => plural(n, 'command');

function lifetimeText(entry: PolicyEntry, now: number): string {
  const limits = entry.limits;
  if (limits === undefined) {
    return 'permanent';
  }
  const base = Object.keys(limits).length === 0 ? 'permanent (empty limits)' : describeLimits(limits, now);
  return limits.renewals === undefined ? base : `${base}, renewed ${plural(limits.renewals, 'time')}`;
}

/** Everything about an allow entry after its text: lifetime, stdin, and the actor that receives it (MACH-331) with the start command of THIS body. */
function entryTail(entry: PolicyEntry, now: number, body: PolicyBody): string {
  const input = entry.input === undefined ? '' : ` | ${describeInput(entry.input)}`;
  const actor = entry.actor === undefined ? '' : ` | ${actorEntryText(entry.actor, body)}`;
  return `${lifetimeText(entry, now)}${input}${actor}`;
}

const ACTOR_SECTION = (n: number): string => `Actors defined on this machine (${n}): a program that runs on it, without a shell, and receives the messages allowed for that actor`;

/** The actor definitions of the body: each one is a program that starts on the machine, so without a baseline every one is shown as granted. */
function addActorDefinitions(out: SummaryBuilder, body: PolicyBody): void {
  const actors = body.actors ?? [];
  if (actors.length === 0) {
    return;
  }
  out.add('section', 0, ACTOR_SECTION(actors.length));
  out.widenCount += actors.length;
  for (const a of actors) out.add('entry', 1, `${a.name} starts ${JSON.stringify(a.command)}`, true);
}

/** The actor definitions against the baseline: new or another start command widens (core bounds the table to 16, so none is left out). */
function addActorDiff(out: SummaryBuilder, body: PolicyBody, baseline: PolicyBody, c: Counters): void {
  const actors = body.actors ?? [];
  const old = baseline.actors ?? [];
  if (actors.length === 0 && old.length === 0) {
    return;
  }
  const v = baseline.version;
  const before = new Map(old.map(a => [a.name, JSON.stringify(a.command)]));
  out.add('section', 0, ACTOR_SECTION(actors.length));
  for (const a of actors) {
    const start = JSON.stringify(a.command);
    const was = before.get(a.name);
    if (was === start) {
      out.add('entry', 1, `${a.name} starts ${start} (unchanged since version ${v})`);
      continue;
    }
    c.otherWidened += 1;
    out.add('entry', 1, was === undefined ? `${a.name} starts ${start} (new since version ${v})` : `${a.name} CHANGED since version ${v}: was ${was}, now starts ${start}`, true);
  }
  const now = new Set(actors.map(a => a.name));
  for (const a of old) {
    if (!now.has(a.name)) {
      out.add('entry', 1, `${a.name} removed since version ${v} (it started ${JSON.stringify(a.command)})`);
    }
  }
}

function textSegments(text: string): SummarySegment[] {
  return splitTypedText(text).map(seg => {
    if (seg.kind === 'text') {
      return { kind: 'text', text: seg.text };
    }
    const d = describePlaceholder(seg.spec, 'windows');
    return { kind: 'placeholder', text: seg.text, label: seg.label, accepts: d.accepts, example: d.example };
  });
}

const NO_ALIASES: readonly CommandAlias[] = [];

/**
 * The line an entry stands for once its command aliases are replaced by their text (command-aliases.md section 3), or undefined when it uses none. A policy
 * body is validated before it is summarized, so an alias that cannot be expanded is a bug or a baseline from another table: fail loudly, never skip.
 */
function expansionOf(text: string, table: readonly CommandAlias[]): string | undefined {
  if (!hasAliasMarker(text)) {
    return undefined;
  }
  const r = expandAliases(text, table);
  if (!r.ok) {
    throw new Error(`summarize: cannot expand the command aliases of ${esc(text)}: ${r.rule}`);
  }
  return r.text;
}

const textOf = (entry: PolicyEntry | DenyEntry): string => (entry.template !== undefined ? entry.template : (entry.command as string));

/** What an entry runs: its text with the aliases of ITS table replaced. Two entries with the same text but another alias text are not the same entry. */
const expandedKey = (entry: PolicyEntry | DenyEntry, table: readonly CommandAlias[]): string => `${canonicalize(entry as unknown as Json)}\u0000${expansionOf(textOf(entry), table) ?? ''}`;

function addEntry(out: SummaryBuilder, entry: PolicyEntry | DenyEntry, tail: string, widens: boolean, table: readonly CommandAlias[]): void {
  const typed = entry.template !== undefined;
  const text = textOf(entry);
  const segments = typed ? textSegments(text) : undefined;
  out.add('entry', 1, `${entry.shell} ${typed ? 'typed' : 'exact'} ${esc(text)} | ${tail}`, widens, segments);
  // The full line the entry runs (for a typed entry: the template after expansion): an alias hides the real command behind a name.
  const expanded = expansionOf(text, table);
  if (expanded !== undefined) {
    out.add('detail', 2, `expands to: ${esc(expanded)}`);
  }
  for (const seg of segments ?? []) {
    if (seg.kind === 'placeholder') {
      out.add('detail', 2, `placeholder ${seg.text}: ${seg.accepts} (example: ${seg.example})`);
    }
  }
}

/** The allow entries of one list, within the budget; says what it leaves out. Returns the number shown. */
function addAllowList(out: SummaryBuilder, list: readonly PolicyEntry[], max: number, now: number, where: string, table: readonly CommandAlias[], body: PolicyBody): void {
  out.widenCount += list.length;
  const shown = Math.min(list.length, max);
  for (const entry of list.slice(0, shown)) {
    addEntry(out, entry, entryTail(entry, now, body), true, table);
  }
  const hidden = list.length - shown;
  if (hidden > 0) {
    out.omitted += hidden;
    out.omittedWidening += hidden;
    out.notShown.push(`${hidden} more allowed ${hidden === 1 ? 'command' : 'commands'} in ${where}`);
    out.add('omitted', 1, `+${hidden} more ${hidden === 1 ? 'command' : 'commands'} not shown (${hidden === 1 ? '1 of them is granted' : `${hidden} of them are granted`}): show the full list before signing`, true);
  }
}

const keyOf = (entry: PolicyEntry | DenyEntry): string => canonicalize(entry as unknown as Json);

interface Counters {
  added: number;
  removed: number;
  unchanged: number;
  otherWidened: number;
}

function checkBaseline(body: PolicyBody, baseline: PolicyBody): void {
  if (baseline.target !== body.target) {
    throw new Error(`summarize: the baseline is for another target (${esc(baseline.target)}), not ${esc(body.target)}`);
  }
  if (baseline.adminKeyId !== body.adminKeyId) {
    throw new Error('summarize: the baseline was signed by another admin key');
  }
  if (baseline.version !== body.baseVersion) {
    throw new Error(`summarize: the baseline version ${baseline.version} is not the base version ${body.baseVersion} of the body`);
  }
}

/** One allow list against the same list of the baseline: added (widening, within the budget), removed, unchanged. */
function addAllowDiff(out: SummaryBuilder, list: readonly PolicyEntry[], before: readonly PolicyEntry[], max: number, now: number, where: string, version: number, c: Counters, table: readonly CommandAlias[], oldTable: readonly CommandAlias[], body: PolicyBody): void {
  // An entry is the same only if it also RUNS the same: a retargeted alias makes every entry that uses it a new entry (added) and the old one a removed entry.
  const old = new Set(before.map(e => expandedKey(e, oldTable)));
  const kept = new Set(list.map(e => expandedKey(e, table)));
  const added = list.filter(e => !old.has(expandedKey(e, table)));
  const same = list.filter(e => old.has(expandedKey(e, table)));
  const gone = before.filter(e => !kept.has(expandedKey(e, oldTable)));
  c.added += added.length;
  c.unchanged += same.length;
  c.removed += gone.length;
  out.widenCount += added.length;
  const text = (e: PolicyEntry): string => entryTail(e, now, body);
  const shown = Math.min(added.length, max);
  for (const entry of added.slice(0, shown)) addEntry(out, entry, text(entry), true, table);
  const hidden = added.length - shown;
  if (hidden > 0) {
    out.omitted += hidden;
    out.omittedWidening += hidden;
    out.notShown.push(`${hidden} more added ${hidden === 1 ? 'command' : 'commands'} in ${where}`);
    out.add('omitted', 1, `+${hidden} more added ${hidden === 1 ? 'command' : 'commands'} not shown (${hidden === 1 ? '1 of them is granted' : `${hidden} of them are granted`}): show the full list before signing`, true);
  }
  for (const entry of gone.slice(0, max)) addEntry(out, entry, `${text(entry)} (removed since version ${version})`, false, oldTable);
  if (gone.length > max) {
    out.omitted += gone.length - max;
    out.notShown.push(`${gone.length - max} more removed commands in ${where}`);
    out.add('omitted', 1, `+${gone.length - max} more removed commands not shown (removals only restrict)`);
  }
  for (const entry of same.slice(0, max)) addEntry(out, entry, `${text(entry)} (unchanged since version ${version})`, false, table);
  if (same.length > max) {
    out.omitted += same.length - max;
    out.notShown.push(`${same.length - max} more unchanged commands in ${where}`);
    out.add('omitted', 1, `+${same.length - max} more unchanged commands not shown (already granted by version ${version})`);
  }
}

const SECTION = (n: number): string => `Command aliases defined for this machine (${n}): a name stands for its FULL text wherever an entry or a block writes <@name>`;

/** The definitions of the body, each with its full text: an alias is signed text that decides what the entries run. */
function addAliasDefinitions(out: SummaryBuilder, table: readonly CommandAlias[]): void {
  if (table.length === 0) {
    return;
  }
  out.add('section', 0, SECTION(table.length));
  for (const a of table) out.add('entry', 1, `<@${a.name}> = ${esc(a.text)}`);
}

/** Every entry of every list and of the block list that uses `name` under `table`, as written and with its full line under the old and the new table. */
function aliasUses(body: PolicyBody, name: string, oldTable: readonly CommandAlias[], table: readonly CommandAlias[]): string[] {
  const out: string[] = [];
  const lists: Array<[string, Array<PolicyEntry | DenyEntry>]> = [
    ['defaults', body.defaults],
    ...Object.keys(body.peers).sort().map((id): [string, PolicyEntry[]] => [`list of peer ${id}`, body.peers[id] as PolicyEntry[]]),
    ['blocked', body.deny ?? []],
  ];
  for (const [where, entries] of lists) {
    entries.forEach((entry, i) => {
      const text = textOf(entry);
      if (!hasAliasMarker(text)) {
        return;
      }
      const now = expandAliases(text, table);
      if (!now.ok || !now.uses.includes(name)) {
        return;
      }
      const before = expandAliases(text, oldTable);
      out.push(`used by ${where} #${i + 1} ${entry.shell} ${entry.template !== undefined ? 'typed' : 'exact'} ${esc(text)}: was ${before.ok ? esc(before.text) : '(not defined before)'}, now ${esc(now.text)}`);
    });
  }
  return out;
}

/** The alias table against the baseline: new, unchanged, removed, and CHANGED (a widening, with every use). */
function addAliasDiff(out: SummaryBuilder, body: PolicyBody, baseline: PolicyBody, c: Counters): void {
  const table = body.aliases ?? NO_ALIASES;
  const oldTable = baseline.aliases ?? NO_ALIASES;
  if (table.length === 0 && oldTable.length === 0) {
    return;
  }
  const v = baseline.version;
  const before = new Map(oldTable.map(a => [a.name, a.text]));
  out.add('section', 0, SECTION(table.length));
  for (const a of table) {
    const was = before.get(a.name);
    if (was === undefined) {
      out.add('entry', 1, `<@${a.name}> = ${esc(a.text)} (new since version ${v})`);
      // A definition added with the entries that use it (a set signed from the Requests page, #388): the text and the entries are read together. The entries carry their own WIDENS mark.
      const uses = aliasUses(body, a.name, oldTable, table);
      if (uses.length === 0) {
        out.add('detail', 2, `no entry uses <@${a.name}> in this policy: it allows nothing by itself`);
      }
      for (const use of uses) out.add('detail', 2, use);
    } else if (was === a.text) {
      out.add('entry', 1, `<@${a.name}> = ${esc(a.text)} (unchanged since version ${v})`);
    } else {
      // The text of an alias decides what every entry that writes it runs: a changed text widens even when no entry is listed (conservative).
      c.otherWidened += 1;
      out.add('entry', 1, `<@${a.name}> CHANGED since version ${v}: was ${esc(was)}, now ${esc(a.text)}: every entry that writes <@${a.name}> now runs the new text`, true);
      const uses = aliasUses(body, a.name, oldTable, table);
      if (uses.length === 0) {
        out.add('detail', 2, `no entry uses <@${a.name}> in this policy`);
      }
      for (const use of uses) out.add('detail', 2, use, true);
    }
  }
  const now = new Set(table.map(a => a.name));
  for (const a of oldTable) {
    if (!now.has(a.name)) {
      out.add('entry', 1, `<@${a.name}> removed since version ${v} (it was ${esc(a.text)})`);
    }
  }
}
/**
 * Version 6: the restrictions the policy folded (`reads`) or the reset it answers (`resets`). Every id and the digest are on screen (a changed id changes the text), within the
 * budget; the omitted ones are counted, never silent. Removing a retained restriction from the machine only takes rights away, so none of it is a widening line.
 */
function addReadsAndResets(out: SummaryBuilder, body: PolicyBody, max: number): void {
  if (body.reads !== undefined) {
    const { ids, digest } = body.reads;
    out.add('note', 0, `Folds ${plural(ids.length, 'restriction')} the machine retained (read from it before signing; the machine drops them once it installs this list)`);
    for (const id of ids.slice(0, max)) out.add('entry', 1, `restriction ${id}`);
    const hidden = ids.length - Math.min(ids.length, max);
    if (hidden > 0) {
      out.omitted += hidden;
      out.notShown.push(`${hidden} more restriction ${hidden === 1 ? 'id' : 'ids'} read`);
      out.add('omitted', 1, `+${hidden} more ${hidden === 1 ? 'restriction' : 'restrictions'} not shown (they are named in the digest below)`);
    }
    out.add('field', 0, `Digest of what was read ${digest}`);
  }
  if (body.resets !== undefined) {
    out.add('note', 0, `Answers a reset of a damaged restriction store (token ${body.resets}): the machine drops every restriction it retained`);
  }
}


export function summarizePolicy(body: PolicyBody, options: SummaryOptions): Summary {
  const max = options.maxItemsPerSection ?? DEFAULT_MAX_ITEMS;
  const out = new SummaryBuilder();
  out.add('title', 0, `Policy for machine ${body.target}: list version ${body.version}, ${body.baseVersion === 0 ? 'the first version' : `edited from version ${body.baseVersion}`}`);
  out.add('field', 0, `Signed by admin key ${body.adminKeyId}`);
  out.add('field', 0, `Issued ${iso(body.issuedAt)}; can be applied from ${iso(body.notBefore)} until ${iso(body.notAfter)}`);
  out.add('field', 0, `Policy format version ${body.v}`);
  addReadsAndResets(out, body, max);
  // Version 7: the cap of a list. It is signed, so it is on screen; it allows no command by itself (an entry still needs its own signature), so it is not a widening line.
  if (body.maxEntriesPerList !== undefined) {
    out.add('field', 0, `Cap of a list: ${body.maxEntriesPerList} entries (the default is 500; an older build refuses this policy and keeps its list)`);
  }
  const table = body.aliases ?? NO_ALIASES;
  if (options.baseline !== undefined) {
    return summarizeAgainst(out, body, options.baseline, options, max);
  }
  const peerIds = Object.keys(body.peers).sort();
  const total = body.defaults.length + peerIds.reduce((n, id) => n + (body.peers[id] as PolicyEntry[]).length, 0);
  if (total > 0) {
    out.add('note', 0, options.noBaselineReason === undefined
      ? 'No previous version is known to the signer: every allowed command below is shown as granted'
      : `No baseline, showing everything: ${options.noBaselineReason}; every allowed command below is shown as granted`);
  }

  addAliasDefinitions(out, table);
  addActorDefinitions(out, body);
  out.add('section', 0, `Allowed for every peer without its own list (${commandsOf(body.defaults.length)})`);
  if (body.defaults.length === 0) {
    out.add('note', 1, '(empty: no command is allowed to a peer without its own list)');
  }
  addAllowList(out, body.defaults, max, options.now, 'the list for every peer', table, body);

  const shownPeers = peerIds.slice(0, max);
  for (const id of shownPeers) {
    const list = body.peers[id] as PolicyEntry[];
    out.add('section', 0, `Own list for peer ${id} (${commandsOf(list.length)}): this peer gets ONLY this list`);
    if (list.length === 0) {
      out.add('note', 1, '(empty: this peer is allowed no command)');
    }
    addAllowList(out, list, max, options.now, `the list for peer ${id}`, table, body);
  }
  const hiddenPeers = peerIds.slice(shownPeers.length);
  if (hiddenPeers.length > 0) {
    const commands = hiddenPeers.reduce((n, id) => n + (body.peers[id] as PolicyEntry[]).length, 0);
    out.widenCount += commands;
    out.omitted += commands;
    out.omittedWidening += commands;
    out.notShown.push(`${plural(hiddenPeers.length, 'peer list')} (${commandsOf(commands)})`);
    out.add('omitted', 0, `+${hiddenPeers.length} more peer ${hiddenPeers.length === 1 ? 'list' : 'lists'} not shown (${commandsOf(commands)} in them${commands > 0 ? ', all granted' : ''}): show the full list before signing`, commands > 0);
  }

  if (body.deny !== undefined) {
    const shown = Math.min(body.deny.length, max);
    out.add('section', 0, `Blocked on this machine (${commandsOf(body.deny.length)}), refused before any allow list is read`);
    for (const entry of body.deny.slice(0, shown)) addEntry(out, entry, entry.reason === undefined ? 'no reason given' : `reason ${esc(entry.reason)}`, false, table);
    const hidden = body.deny.length - shown;
    if (hidden > 0) {
      out.omitted += hidden;
      out.notShown.push(`${hidden} more blocked ${hidden === 1 ? 'command' : 'commands'}`);
      out.add('omitted', 1, `+${hidden} more blocked ${hidden === 1 ? 'command' : 'commands'} not shown (blocks only restrict): show the full list before signing`);
    }
  }
  if (options.noBaselineReason !== undefined) {
    out.baseline = null;
  }
  return out.build(POLICY_DOMAIN, out.widenCount > 0);
}

function summarizeAgainst(out: SummaryBuilder, body: PolicyBody, baseline: PolicyBody, options: SummaryOptions, max: number): Summary {
  checkBaseline(body, baseline);
  const v = baseline.version;
  const c: Counters = { added: 0, removed: 0, unchanged: 0, otherWidened: 0 };
  const table = body.aliases ?? NO_ALIASES;
  const oldTable = baseline.aliases ?? NO_ALIASES;
  out.add('note', 0, `Compared with version ${v}, the last list signed in this extension for this machine (not the page's word): only what is added widens`);
  addAliasDiff(out, body, baseline, c);
  addActorDiff(out, body, baseline, c);
  out.add('section', 0, `Allowed for every peer without its own list (${commandsOf(body.defaults.length)})`);
  if (body.defaults.length === 0) {
    out.add('note', 1, '(empty: no command is allowed to a peer without its own list)');
  }
  addAllowDiff(out, body.defaults, baseline.defaults, max, options.now, 'the list for every peer', v, c, table, oldTable, body);

  const peerIds = Object.keys(body.peers).sort();
  const shownPeers = peerIds.slice(0, max);
  for (const id of shownPeers) {
    const list = body.peers[id] as PolicyEntry[];
    out.add('section', 0, `Own list for peer ${id} (${commandsOf(list.length)}): this peer gets ONLY this list`);
    if (list.length === 0) {
      out.add('note', 1, '(empty: this peer is allowed no command)');
    }
    addAllowDiff(out, list, baseline.peers[id] ?? [], max, options.now, `the list for peer ${id}`, v, c, table, oldTable, body);
  }
  const hiddenPeers = peerIds.slice(shownPeers.length);
  if (hiddenPeers.length > 0) {
    // Not shown at all, so nothing can be told apart: every command of these lists is counted as granted (conservative).
    const commands = hiddenPeers.reduce((n, id) => n + (body.peers[id] as PolicyEntry[]).length, 0);
    c.added += commands;
    out.widenCount += commands;
    out.omitted += commands;
    out.omittedWidening += commands;
    out.notShown.push(`${plural(hiddenPeers.length, 'peer list')} (${commandsOf(commands)})`);
    out.add('omitted', 0, `+${hiddenPeers.length} more peer ${hiddenPeers.length === 1 ? 'list' : 'lists'} not shown (${commandsOf(commands)} in them${commands > 0 ? ', all counted as granted' : ''}): show the full list before signing`, commands > 0);
  }
  // A peer that had its own list and has none now falls back to the list for every peer: that can widen even if no command is added.
  for (const id of Object.keys(baseline.peers).sort()) {
    if (body.peers[id] !== undefined) {
      continue;
    }
    c.otherWidened += 1;
    out.add('section', 0, `Own list of peer ${id} removed since version ${v}: this peer now gets the list for every peer (${commandsOf(body.defaults.length)})`, true);
  }

  const deny = body.deny ?? [];
  // A block that is spelled the same but whose alias now stands for other text blocks something else: the old command is no longer refused (a lifted block).
  const kept = new Set(deny.map(e => expandedKey(e, table)));
  const unblocked = (baseline.deny ?? []).filter(e => !kept.has(expandedKey(e, oldTable)));
  if (body.deny !== undefined || unblocked.length > 0) {
    const shown = Math.min(deny.length, max);
    out.add('section', 0, `Blocked on this machine (${commandsOf(deny.length)}), refused before any allow list is read`);
    for (const entry of deny.slice(0, shown)) addEntry(out, entry, entry.reason === undefined ? 'no reason given' : `reason ${esc(entry.reason)}`, false, table);
    const hidden = deny.length - shown;
    if (hidden > 0) {
      out.omitted += hidden;
      out.notShown.push(`${hidden} more blocked ${hidden === 1 ? 'command' : 'commands'}`);
      out.add('omitted', 1, `+${hidden} more blocked ${hidden === 1 ? 'command' : 'commands'} not shown (blocks only restrict): show the full list before signing`);
    }
    // Lifting a block is a widening: the command can run again if an allow entry matches it.
    for (const entry of unblocked) {
      c.otherWidened += 1;
      addEntry(out, entry, `Unblocked since version ${v}: it is no longer refused first`, true, oldTable);
    }
  }
  out.baseline = { version: v, ...c };
  // addEntry prefixes the entry text: the "Unblocked ..." wording is in its tail, so the text reads "bash exact "..." | Unblocked since version N".
  return out.build(POLICY_DOMAIN, c.added > 0 || c.otherWidened > 0);
}
