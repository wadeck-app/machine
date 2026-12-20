import type { CommandAlias } from './commandAlias.js';

// Command alias definitions PROPOSED by a manifest (#388, command-aliases.md section 7). Pure, no I/O.
//
// A proposal grants nothing: it is display data until an admin signs a policy body that carries it. Three rules, shared by the target (submit, status), the admin
// machine (CLI and page) and the signer, so they cannot drift apart:
//   - a definition for a name the table already defines with the SAME text is a no-op (never added twice);
//   - a definition for a name the table defines with ANOTHER text is a conflict: changing a meaning would widen every entry that uses the name, silently, so it is
//     refused (`machine admin cmd-alias set` shows every use and is the way to change one);
//   - only the definitions that ticked entries USE are added to the signed table.

export interface ProposalConflict {
  name: string;
  /** The text the table defines now. */
  current: string;
  /** The text the manifest proposes. */
  proposed: string;
}

const byName = (a: CommandAlias, b: CommandAlias): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/** The definitions of `defined` for a name the `table` defines with another text. */
export function proposalConflicts(defined: readonly CommandAlias[] | undefined, table: readonly CommandAlias[] | undefined): ProposalConflict[] {
  const known = new Map((table ?? []).map((a) => [a.name, a.text]));
  return (defined ?? []).flatMap((d) => {
    const current = known.get(d.name);
    return current !== undefined && current !== d.text ? [{ name: d.name, current, proposed: d.text }] : [];
  });
}

/** The definitions of `defined` whose name the `table` does not define yet: what signing would ADD (a same-text definition is a no-op). */
export function newProposals(defined: readonly CommandAlias[] | undefined, table: readonly CommandAlias[] | undefined): CommandAlias[] {
  const known = new Set((table ?? []).map((a) => a.name));
  return (defined ?? []).filter((d) => !known.has(d.name)).sort(byName);
}

/** The table an entry of a set is read with: the table of the policy, plus the new proposals (the table wins on a name both define: that is a conflict, reported apart). */
export function effectiveTable(table: readonly CommandAlias[] | undefined, defined: readonly CommandAlias[] | undefined): CommandAlias[] {
  return [...(table ?? []), ...newProposals(defined, table)].sort(byName);
}

/** The new proposals that an entry list actually uses (an alias used by no ticked entry is never added), by name, sorted. */
export function usedProposals(uses: ReadonlyArray<readonly string[] | undefined>, defined: readonly CommandAlias[] | undefined, table: readonly CommandAlias[] | undefined): CommandAlias[] {
  const used = new Set(uses.flatMap((u) => u ?? []));
  return newProposals(defined, table).filter((d) => used.has(d.name));
}

/** The sentence for a conflict: the cause, why it matters and the fix. `machine` names the target when it is known. */
export function proposalConflictMessage(c: ProposalConflict, machine?: string): string {
  const where = machine === undefined ? 'on the target' : `on "${machine}"`;
  const shell = machine === undefined ? '<machine>' : machine;
  return `the manifest defines <@${c.name}> as ${JSON.stringify(c.proposed)} but it is already defined ${where} as ${JSON.stringify(c.current)}: a changed meaning would widen every entry that uses it without anyone reading them. Change an alias with \`machine admin cmd-alias set ${shell} ${c.name} "<text>"\` (it shows every entry that uses it), or write the manifest without that definition`;
}
