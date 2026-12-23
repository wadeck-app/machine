import { shortDigest, type AdminSetView, type CommandAlias, type nextPolicyBodyMany, type PolicyEntry, type SetEntryPlan } from '@wadeck-app/machine-core';
import { entryLine, expansionLines, prunedLines, renewalLines } from './allowText.js';
import { entryLines, setHeaderLines } from './allowSetBlock.js';

// The review screen of a set, everything the owner reads BEFORE the question and the passphrase: the set with every entry in full, then what the signed policy changes. Shared by
// `machine admin allow-set` (admin key) and `machine policy allow-set` (local key, MACH-168), so both show the same thing.

type ChangedEdit = Extract<ReturnType<typeof nextPolicyBodyMany>, { changed: true }>;

export function setReviewScreen(i: {
  view: AdminSetView;
  plan: SetEntryPlan[];
  edit: ChangedEdit;
  chosenPlan: SetEntryPlan[];
  /** The entries picked (numbers) and the ones left, as the signing command computed them. */
  picked: number[];
  left: SetEntryPlan[];
  aliases: CommandAlias[];
  /** How many picked entries take their lifetime from the caller's hint. */
  fromHint: number;
  now: number;
}): { set: string; changes: string } {
  const { view, plan, edit, chosenPlan, left, aliases, fromHint, now } = i;
  const alreadyAllowed = plan.filter((p) => p.status === 'already-allowed').length;
  return {
    set: `${[...setHeaderLines(view, now, ''), ...plan.flatMap((p) => entryLines(p, '  '))].join('\n')}\n\n`,
    changes: [
      ...edit.addedAliases.flatMap((d) => {
        const by = chosenPlan.filter((p) => p.proposed?.includes(d.name) === true).map((p) => p.index);
        return [`+ alias <@${d.name}> = ${JSON.stringify(d.text)}  (proposed by the set, ${by.length === 0 ? 'ticked alone: no entry is signed with it' : `used by ${by.length === 1 ? 'entry' : 'entries'} ${by.join(', ')}`})`];
      }),
      ...edit.added.flatMap((e: PolicyEntry) => [`+ ${entryLine(e, now)}`, ...expansionLines(e, aliases, '    ')]),
      ...renewalLines(edit.renewed, now).map((l) => l.trimStart()),
      ...prunedLines(edit.prunedEntries, now).map((l) => l.trimStart()),
      `from the set "${view.name}" (${shortDigest(view.digest)}) asked by ${view.peerName}: adds ${edit.added.length}, already allowed ${alreadyAllowed}, renews ${edit.renewed.length}${left.length > 0 ? `, declines ${left.length} (entries ${left.map((p) => p.index).join(', ')}, not picked)` : ''}`,
      chosenPlan.length === 0
        ? 'no entry is signed: only the alias definitions above (the entries of the set keep waiting; allow them after this policy is in force)'
        : fromHint > 0
        ? `lifetime from the manifest for ${fromHint} entr${fromHint === 1 ? 'y' : 'ies'}: asked by the caller, not decided by you (see each line above)${fromHint < chosenPlan.length ? `; chosen by you for the ${chosenPlan.length - fromHint} other` : ''}`
        : 'lifetime chosen by you: it applies to every picked entry',
      '',
    ].join('\n'),
  };
}
