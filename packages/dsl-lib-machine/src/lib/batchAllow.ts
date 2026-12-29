// Pure part of the batch Allow (inline mode of the Requests page): the selected requests become ONE policy per target machine, signed in a single
// unlock. Grouping only; the entries are put in the policy by machine-webcrypto `nextPolicyBodyMany`.

import type { CommandAlias, InputDeclaration } from '@wadeck-app/machine-core';
import type { AllowRenewal } from './allowFlow.js';

export interface BatchRow {
  id: string;
  machine: { uuid: string; name: string };
  shell: string;
  command: string;
  /** `command` is a generic typed entry (the template of a read-only request), signed as a template. */
  typed?: boolean;
  /** The request waits for the renewal of an exhausted or expired entry: the policy gets that entry replaced, by ITS text (the template of a typed entry). */
  renewal?: AllowRenewal;
  /** The rule the caller declared for the stdin of the request: the entry carries it. */
  input?: InputDeclaration;
  /** The entry allows MESSAGES to this actor (an entry of a set, MACH-331); `actorLine` says it in words for the confirmation. */
  actor?: string;
  actorLine?: string;
  /** The definitions of the aliases this request only PROPOSES (a ticked entry of a set, #388): signed with it in the same policy. */
  aliasDefs?: CommandAlias[];
}

export interface BatchGroup {
  machine: { uuid: string; name: string };
  /** Every selected request of this machine. */
  rows: BatchRow[];
  /** What the policy gets: one entry per distinct shell and text (two requests for the same command are one entry). */
  entries: Array<{ shell: string; command: string; typed?: boolean; renewal?: AllowRenewal; input?: InputDeclaration; actor?: string }>;
  /** The alias definitions the selected rows carry, each once (same name and text), sorted by name. A name with two texts is kept twice: signing refuses it loudly. */
  aliases: CommandAlias[];
}

/** The definitions the owner ticked ALONE in the sets of a batch (an alias is allowable with no entry): signed in the policy of their machine, which exists even with no row. */
export interface AliasPick {
  machine: { uuid: string; name: string };
  aliases: readonly CommandAlias[];
}

/** Groups by target machine (first selected first); entries are unique by shell and text. */
export function groupSelection(rows: BatchRow[], aliasPicks: readonly AliasPick[] = []): BatchGroup[] {
  const groups = new Map<string, BatchGroup>();
  for (const r of rows) {
    let group = groups.get(r.machine.uuid);
    if (group === undefined) {
      group = { machine: r.machine, rows: [], entries: [], aliases: [] };
      groups.set(r.machine.uuid, group);
    }
    group.rows.push(r);
    for (const d of r.aliasDefs ?? []) {
      if (!group.aliases.some((x) => x.name === d.name && x.text === d.text)) {
        group.aliases.push(d);
      }
    }
    // A renewal is named by the entry it renews: two requests answered by one entry are ONE entry (it is renewed once).
    const text = r.renewal?.entry ?? r.command;
    if (!group.entries.some((e) => e.shell === r.shell && (e.renewal?.entry ?? e.command) === text && JSON.stringify(e.input) === JSON.stringify(r.input) && e.actor === r.actor)) {
      group.entries.push({ shell: r.shell, command: text, ...(r.typed === true ? { typed: true } : {}), ...(r.renewal !== undefined ? { renewal: r.renewal } : {}), ...(r.input !== undefined ? { input: r.input } : {}), ...(r.actor !== undefined ? { actor: r.actor } : {}) });
    }
  }
  for (const p of aliasPicks) {
    if (p.aliases.length === 0) {
      continue;
    }
    let group = groups.get(p.machine.uuid);
    if (group === undefined) {
      group = { machine: p.machine, rows: [], entries: [], aliases: [] };
      groups.set(p.machine.uuid, group);
    }
    for (const d of p.aliases) {
      if (!group.aliases.some((x) => x.name === d.name && x.text === d.text)) {
        group.aliases.push(d);
      }
    }
  }
  for (const g of groups.values()) g.aliases.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.text < b.text ? -1 : 1));
  return [...groups.values()];
}

/** The distinct stdin declarations of the selection with the number of requests under each (first seen first): what the bar shows before the passphrase. A request without one is not listed. */
export function inputGroups(rows: Array<Pick<BatchRow, 'input'>>): Array<{ input: InputDeclaration; count: number }> {
  const groups = new Map<string, { input: InputDeclaration; count: number }>();
  for (const r of rows) {
    if (r.input === undefined) {
      continue;
    }
    const key = JSON.stringify(r.input);
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, { input: r.input, count: 1 });
    } else {
      group.count += 1;
    }
  }
  return [...groups.values()];
}

/** The label of the sticky bar; `detailed` adds what is signed (shown when the selection spans several machines). */
export function selectionSummary(groups: BatchGroup[], detailed = false): string {
  const count = groups.reduce((n, g) => n + g.rows.length, 0);
  const base = `Allow ${count} selected`;
  return detailed && groups.length > 1 ? `${base} (${groups.length} machines, ${groups.length} policies, one passphrase)` : base;
}
