import { aliasesToSign, effectiveTable, type CommandAlias, type InputDeclaration, type LifetimeInput, type PolicyEntry, type SetEntryPlan } from '@wadeck-app/machine-core';
import { refuseUnsafePathTokens } from './allowSafety.js';
import { buildAllowEntry } from './allowText.js';

export interface BuildSetEntriesInput {
  plan: readonly SetEntryPlan[];
  /** The 1-based plan numbers to sign. */
  indices: readonly number[];
  /** The definitions the set (or manifest) proposes. */
  proposals: readonly CommandAlias[] | undefined;
  /** Alias names to sign even when no picked entry uses them. */
  explicit?: readonly string[];
  /** The alias table of the policy the edit starts from. */
  held: readonly CommandAlias[] | undefined;
  /** One lifetime per index, in the order of `indices` (each caller validates them first, with its own error and fix). */
  lifetimes: readonly LifetimeInput[];
  stdinOf: (p: SetEntryPlan) => InputDeclaration | undefined;
  now: number;
}

/**
 * The one place that turns the picked entries of a set or a manifest into the policy entries and the alias table that are signed with them (`admin allow-set`, `policy allow-set`,
 * `admin allow-set-all`): the definitions to sign, the table the machine will have, then every entry built and refused when a path token is unsafe once expanded.
 */
export function buildSetEntries(i: BuildSetEntriesInput): { defined: CommandAlias[]; aliases: CommandAlias[]; entries: PolicyEntry[] } {
  const defined = aliasesToSign(i.plan, i.indices, i.proposals, i.explicit ?? []);
  const aliases = effectiveTable(i.held, defined);
  const entries = i.indices.map((index, n) => {
    const p = i.plan[index - 1] as SetEntryPlan;
    const built = buildAllowEntry(p.text, p.shell, i.lifetimes[n] as LifetimeInput, i.now, i.stdinOf(p), aliases);
    refuseUnsafePathTokens(built, aliases);
    return p.actor === undefined ? built : { ...built, actor: p.actor };
  });
  return { defined, aliases, entries };
}
