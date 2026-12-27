import type { AllowSet } from './allowSetFlow.js';
import { entriesLeft } from './allowSetFlow.js';

// The ticks of a set as ONE thing (MACH-232): the set (parent) and what it holds (the entries and the aliases it proposes) must say the same. Pure, no React.

type Ticked = Pick<AllowSet, 'entries' | 'proposedAliases'>;

/** What a tick of the whole set ticks: every entry and every alias that can be signed. */
export function allTicks(set: Ticked): { entries: Set<number>; aliases: Set<string> } {
  return {
    entries: new Set(entriesLeft(set.entries).filter((e) => e.pickable).map((e) => e.index)),
    aliases: new Set((set.proposedAliases ?? []).filter((a) => a.pickable).map((a) => a.name)),
  };
}

export interface TickState {
  state: 'all' | 'some' | 'none';
  ticked: number;
  total: number;
}

/** All, none or partial: `aliasSigned` are the aliases signed with the selection (ticked alone or locked by a ticked entry). */
export function tickState(set: Ticked, ticked: ReadonlySet<number>, aliasSigned: ReadonlySet<string>): TickState {
  const all = allTicks(set);
  const total = all.entries.size + all.aliases.size;
  const done = [...all.entries].filter((i) => ticked.has(i)).length + [...all.aliases].filter((n) => aliasSigned.has(n)).length;
  return { state: total > 0 && done === total ? 'all' : done === 0 ? 'none' : 'some', ticked: done, total };
}

// Same rule as machine-core `shellQuote` (that barrel cannot be imported by the page): a text a terminal reads as written.
function quoted(text: string): string {
  if (!/["$`\\]/.test(text)) {
    return `"${text}"`;
  }
  if (!text.includes("'")) {
    return `'${text}'`;
  }
  return `"${text.replace(/(["$`\\])/g, '\\$1')}"`;
}

/** The standalone command that defines ONE alias on a machine (an alias no entry uses is not signed by the CLI together with entries). `local`: the machine manages its own allow list. */
export function aliasDefineCommand(i: { machine: string; name: string; text: string; local: boolean }): string {
  return i.local ? `machine policy cmd-alias set ${i.name} ${quoted(i.text)}` : `machine admin cmd-alias set ${i.machine} ${i.name} ${quoted(i.text)}`;
}
