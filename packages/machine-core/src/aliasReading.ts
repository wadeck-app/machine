import { expandAliases, hasAliasMarker, type CommandAlias } from './commandAlias.js';
import type { StoredNotice } from './requestNotice.js';

// What a row shows of a command alias at READ time (command-aliases.md section 5, T-03). The expansion is computed by whoever LISTS the request, from a signed table
// (the policy in force, or the last one signed for the machine that reported a notice): never stored, never sent by the caller, never taken from a frame. Pure, no I/O.

export interface ExpansionReading {
  /** The line the alias form stands for. */
  expanded?: string;
  /** Why there is no expansion although the command uses an alias: the alias is not defined in the table, or the use is refused. */
  expansionNote?: string;
}

/** A notice of another machine as the recipient lists it: the stored notice plus what its aliases stand for, computed when it is read. */
export type ReadNotice = StoredNotice & ExpansionReading & { renewalExpanded?: string };

/** The expansion of `command` from `table`, or the note that says why there is none. A command without alias gives `{}`. `undefinedText` words the note of an unknown alias. */
export function readExpansion(command: string, table: readonly CommandAlias[] | undefined, undefinedText: (name: string) => string): ExpansionReading {
  if (!hasAliasMarker(command)) {
    return {};
  }
  const r = expandAliases(command, table ?? []);
  if (r.ok) {
    return r.uses.length > 0 ? { expanded: r.text } : {};
  }
  if (r.kind === 'unknown' && r.alias !== undefined) {
    return { expansionNote: undefinedText(r.alias) };
  }
  return { expansionNote: `cannot be expanded: ${r.rule}` };
}

/** The expansion of the entry a renewal replaces (its text may be written with aliases); undefined when there is none to show. */
export function readRenewalExpansion(entry: string, table: readonly CommandAlias[] | undefined, undefinedText: (name: string) => string): string | undefined {
  return readExpansion(entry, table, undefinedText).expanded;
}
