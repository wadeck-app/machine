import type { CommandAlias } from './commandAlias.js';
import type { PolicyBody } from './policy.js';
import { commandAliasUses, nextCommandAliasBody, nextPolicyBodyRemoveMany, type CommandAliasEdit, type CommandAliasUse, type EditContext } from './policyEdit.js';

// Aliases CHANGED or DROPPED by the same signature as the entries that are added (MACH-292, `machine admin allow-set-all --replace-alias / --drop-alias`). Pure, no I/O.
// Both reuse the editor of `machine admin cmd-alias`, so the review (old and new text, every use before and after) is the same. Nothing here is a right by itself: a changed
// text widens every entry that uses it, so the caller must have been told explicitly (hard rule 4: only the admin signature makes it valid).

export interface AliasRewrite {
  /** The definitions that REPLACE the signed text of the same name (a name the policy lacks, or defines with the same text, is no replacement). */
  replace: readonly CommandAlias[];
  /** The aliases to remove, with the entries that use them (a name the policy lacks is no drop). */
  drop: readonly string[];
}

export interface DroppedAlias {
  name: string;
  /** The text it had. */
  text: string;
  /** Every entry that uses it, all of which are removed. */
  uses: CommandAliasUse[];
  /** Peers whose own list is now empty (the default list does not apply to them: they may run nothing). */
  emptiedPeerLists: string[];
}

export interface AliasRewriteResult {
  /** The policy after the changes, with the version and base version it started from (the caller bumps it once); the policy itself when nothing changed. */
  body: PolicyBody | undefined;
  replaced: Array<Extract<CommandAliasEdit, { changed: true }>>;
  dropped: DroppedAlias[];
}

export function rewriteAliases(current: PolicyBody | undefined, ctx: EditContext, change: AliasRewrite): AliasRewriteResult {
  const both = change.drop.filter((n) => change.replace.some((r) => r.name === n));
  if (both.length > 0) {
    throw new Error(`${both.map((n) => `<@${n}>`).join(', ')} is both replaced and dropped: choose one (--replace-alias or --drop-alias). Nothing was signed`);
  }
  let working = current;
  const dropped: DroppedAlias[] = [];
  for (const name of change.drop) {
    const table = working?.aliases ?? [];
    const existing = table.find((a) => a.name === name);
    if (working === undefined || existing === undefined) {
      continue;
    }
    const uses = commandAliasUses(working, name, table);
    const blocks = uses.filter((u) => u.list === 'deny');
    if (blocks.length > 0) {
      throw new Error(`<@${name}> is used by ${blocks.length === 1 ? 'a block' : `${blocks.length} blocks`} of "${ctx.machineName ?? 'this machine'}" (deny list ${blocks.map((u) => `#${u.index}`).join(', ')}): dropping the alias would have to remove them, and removing a block widens. Remove the block first (machine admin block ${ctx.machineName ?? '<machine>'} --remove --index ${blocks[0]?.index}), then drop the alias. Nothing was signed`);
    }
    const gone = uses.map((u) => ({ index: u.index, shell: u.shell, text: u.text, ...(u.list === 'defaults' ? {} : { peer: u.list }) }));
    let emptiedPeerLists: string[] = [];
    if (gone.length > 0) {
      const removed = nextPolicyBodyRemoveMany(working, ctx, gone);
      working = removed.body;
      emptiedPeerLists = removed.emptiedPeerLists;
    }
    const edit = nextCommandAliasBody(working, ctx, { kind: 'remove', name });
    if (!edit.changed) {
      throw new Error(`<@${name}> could not be dropped (${edit.reason}). Nothing was signed`);
    }
    working = edit.body;
    dropped.push({ name, text: existing.text, uses, emptiedPeerLists });
  }
  const replaced: AliasRewriteResult['replaced'] = [];
  for (const r of change.replace) {
    if (working?.aliases?.some((a) => a.name === r.name) !== true) {
      continue;
    }
    const edit = nextCommandAliasBody(working, ctx, { kind: 'set', name: r.name, text: r.text });
    if (!edit.changed) {
      continue;
    }
    working = edit.body;
    replaced.push(edit);
  }
  if (current === undefined || working === current) {
    return { body: current, replaced, dropped };
  }
  return { body: { ...(working as PolicyBody), version: current.version, baseVersion: current.baseVersion }, replaced, dropped };
}
