import { actorEntryText } from './actorDefinition.js';
import { aliasProgramProblem } from './aliasProgram.js';
import type { CommandAlias } from './commandAlias.js';
import { describeLimits } from './lifetime.js';
import { denyText, entryExpansion, entryKey, entryText, isTyped, isTypedDeny, type DenyEntry, type PolicyBody, type PolicyEntry, type Shell } from './policy.js';

// The allow list of a policy as data: what `machine allowed` prints and the Allowed page of the module shows. Pure, no I/O: the caller says
// which names the peers have and, only on the target machine, how many calls each entry has used.

export interface AllowedEntryView {
  /** Place in its list, from 1 (what `--remove --index` takes). */
  index: number;
  shell: Shell;
  /** The command or template as signed. */
  text: string;
  typed: boolean;
  maxCalls?: number;
  /** Epoch seconds. */
  expiresAt?: number;
  /** Calls already counted: only known on the target machine, absent for a policy signed here for another machine. */
  used?: number;
  /** The lifetime in words (describeLimits). */
  lifetime: string;
  /** Present only when the text uses command aliases: the FULL line it stands for (command-aliases.md section 5), and the names used. */
  expanded?: string;
  aliases?: string[];
  /** Present only for an entry that allows messages to an actor: its name and how it is started (actorEntryText). */
  actorLine?: string;
}

export interface AllowedListView {
  /** `default`: every trusted peer without a list of its own. `peer`: only that peer (its list replaces the default). */
  scope: 'default' | 'peer';
  peer?: { uuid: string; name: string };
  entries: AllowedEntryView[];
}

/** `{ expanded, aliases }` when the entry uses a command alias, else nothing: the views of a policy without alias are what they always were. */
function expansionOf(entry: PolicyEntry | DenyEntry, aliases: readonly CommandAlias[] | undefined): { expanded?: string; aliases?: string[] } {
  const e = entryExpansion(entry, aliases ?? []);
  return e === undefined || e.uses.length === 0 ? {} : { expanded: e.text, aliases: [...new Set(e.uses)] };
}

function entryView(entry: PolicyEntry, index: number, now: number, used: number | undefined, body: Pick<PolicyBody, 'aliases' | 'actors'>): AllowedEntryView {
  const { maxCalls, expiresAt } = entry.limits ?? {};
  return {
    index,
    shell: entry.shell,
    text: entryText(entry),
    typed: isTyped(entry),
    ...(maxCalls === undefined ? {} : { maxCalls }),
    ...(expiresAt === undefined ? {} : { expiresAt }),
    ...(used === undefined || maxCalls === undefined ? {} : { used }),
    lifetime: describeLimits(entry.limits, now, maxCalls === undefined ? undefined : used),
    ...expansionOf(entry, body.aliases),
    ...(entry.actor === undefined ? {} : { actorLine: actorEntryText(entry.actor, body) }),
  };
}

export function allowedLists(body: Pick<PolicyBody, 'defaults' | 'peers' | 'aliases' | 'actors'>,nameOf: (uuid: string) => string, now: number, counters?: { count(key: string): number }): AllowedListView[] {
  const entriesOf = (scope: string, list: PolicyEntry[]): AllowedEntryView[] =>
    list.map((e, i) => entryView(e, i + 1, now, counters === undefined ? undefined : counters.count(entryKey(scope, e)), body));
  return [
    { scope: 'default', entries: entriesOf('default', body.defaults) },
    ...Object.entries(body.peers).map(([uuid, list]): AllowedListView => ({ scope: 'peer', peer: { uuid, name: nameOf(uuid) }, entries: entriesOf(uuid, list) })),
  ];
}

/** An entry of the deny list as shown (deny-list.md, section 5): `index` is the place in `body.deny` from 1, what `--remove --index` takes. */
export interface BlockedEntryView {
  index: number;
  shell: Shell;
  /** The command, or the template as signed. */
  text: string;
  typed: boolean;
  /** The words of the admin, when there are some. */
  reason?: string;
  /** Present only when the text uses command aliases: the FULL line it stands for, and the names used. */
  expanded?: string;
  aliases?: string[];
}

/** The deny list of a body, numbered in the signed order; empty when the body has none. Read-only: nothing here edits a block. */
export function blockedList(body: Pick<PolicyBody, 'deny' | 'aliases'>): BlockedEntryView[] {
  return (body.deny ?? []).map((entry, i): BlockedEntryView => ({ index: i + 1, shell: entry.shell, text: denyText(entry), typed: isTypedDeny(entry), ...(entry.reason === undefined ? {} : { reason: entry.reason }), ...expansionOf(entry, body.aliases) }));
}

/** One command alias of a policy as shown: the name, its FULL text, and how many entries (allow lists and deny list) use it. */
export interface CommandAliasView {
  name: string;
  text: string;
  uses: number;
  /** The program of the text can never match a typed entry (aliasProgramProblem): a warning, an alias signed before this rule is never refused. */
  warning?: string;
}

/** The command aliases of a body in the signed order (sorted by name); empty when it has none. Read-only. */
export function commandAliasView(body: Pick<PolicyBody, 'defaults' | 'peers' | 'deny' | 'aliases'>): CommandAliasView[] {
  const table = body.aliases ?? [];
  const entries: Array<PolicyEntry | DenyEntry> = [...body.defaults, ...Object.values(body.peers).flat(), ...(body.deny ?? [])];
  const counts = new Map<string, number>();
  for (const entry of entries) {
    for (const name of entryExpansion(entry, table)?.uses ?? []) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return table.map((a): CommandAliasView => {
    const warning = aliasProgramProblem(a.text);
    return { name: a.name, text: a.text, uses: counts.get(a.name) ?? 0, ...(warning === undefined ? {} : { warning }) };
  });
}
