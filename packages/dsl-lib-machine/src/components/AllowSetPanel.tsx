import React from 'react';
import { Checkbox, Notice, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { aliasDefineCommand } from '../lib/setTickState.js';
import { provenanceNote } from '../lib/setProvenance.js';
import type { AllowSetItem } from './requestRows.js';
import { AllowSetEntries } from './AllowSetEntries.js';
import { BlockedSetNote } from './BlockedAllowNote.js';
import type { SetTicks } from './useSetTicks.js';

// The open row of a set (D-set-actions-in-bar): the entries and the aliases to READ and TICK, nothing else. Allow and Deny of the set are the icons of its row and the batch bar under the table (one
// sign-many click, the lifetime is its "Allow for"); no form, no button and no lifetime here. Every text of the set (name, entries, reasons) is the caller's: it is shown as text nodes only.

export interface AllowSetPanelProps {
  item: AllowSetItem;
  /** Seconds left, from the row. */
  left: number;
  ticks: SetTicks;
}

/** The ONE sentence about what is left unticked: "Entry 3 is not ticked: it will be declined." / "Entries 3 and 4 are ...". */
export function declineSentence(numbers: readonly number[]): string {
  if (numbers.length === 1) {
    return `Entry ${numbers[0]} is not ticked: it will be declined.`;
  }
  const list = `${numbers.slice(0, -1).join(', ')} and ${numbers[numbers.length - 1]}`;
  return `Entries ${list} are not ticked: they will be declined.`;
}

export function AllowSetPanel({ item, left, ticks }: AllowSetPanelProps) {
  const { set, canAllow, allowNote } = item;
  const sel = ticks.selectionOf(item);
  const live = canAllow && left > 0;
  const st = ticks.stateOf(item);
  const nextCommand = `machine admin allow-set ${set.machine.name} ${set.id.slice(0, 8)} --entries ${sel.picked.map((e) => e.index).join(',') || '<numbers>'}`;
  return (
    <VerticalStack gap="gap-1.5" role="group" ariaLabel={`Set of commands ${set.name}`} data-testid="set-card">
      {set.provenance !== undefined && <Notice variant="default" label={provenanceNote(set.provenance, set.machine.name, Math.floor(Date.now() / 1000))} />}
      {set.statusNote !== undefined && <Notice variant="warning" label={set.statusNote} />}
      {/* What is not ticked is said ONCE; why an entry needs a look is the tooltip of its badge. */}
      {/* The row's own box (left of the table) picks it for the batch bar; these ticks are what Allow signs. Said once, so the two are not confused. */}
      {live && <Text size="xs" tone="muted" data={{ testid: 'set-ticks-note' }} text="Ticked entries are what Allow signs." />}
      {live && sel.toDecline.length > 0 && sel.picked.length + sel.signedAliases.length > 0 && <Text size="xs" tone="muted" text={declineSentence(sel.toDecline)} />}
      {/* The set and what it holds are ONE tick (MACH-232): all, none, or partial with how many. */}
      {live && st.total > 0 && (
        <VerticalStack gap="gap-0.5">
          <Checkbox label="Whole set" checked={st.state === 'all'} indeterminate={st.state === 'some'} onChange={(ev) => (ev.target.checked ? ticks.tickAll(set) : ticks.untickAll(set))} />
          {st.state === 'some' && <Text size="xs" tone="muted" data={{ testid: 'set-partial' }} text={`${st.ticked} of ${st.total} ticked: Allow signs only these. Tick the set to sign everything.`} />}
        </VerticalStack>
      )}
      <AllowSetEntries
        entries={set.entries}
        ticked={sel.ticked}
        aliases={set.proposedAliases ?? []}
        aliasTicks={sel.aliasSel}
        canAllow={live}
        onToggle={(index, on) => ticks.tick(set, index, on)}
        onToggleAlias={(name, on) => ticks.tickAlias(set, name, on)}
        aliasCommand={(a) => aliasDefineCommand({ machine: set.machine.name, name: a.name, text: a.text, local: item.noAdminCommand === true })}
      />
      {/* A machine that manages its own allow list: one plain sentence and the two commands to run there, each copyable (T5); no admin command exists for it. */}
      {!canAllow && item.noAdminCommand === true && <BlockedSetNote machine={set.machine.name} setId={set.id} />}
      {!canAllow && item.noAdminCommand !== true && (
        <VerticalStack gap="gap-1">
          {allowNote !== '' && <Notice variant="default" label={allowNote} />}
          <Text mono size="xs" wrap="anywhere" text={nextCommand} />
        </VerticalStack>
      )}
      {left <= 0 && <Notice variant="default" label="This set expired on the machine that holds it: nothing was granted. The caller sends its manifest again if it still needs it." />}
    </VerticalStack>
  );
}
