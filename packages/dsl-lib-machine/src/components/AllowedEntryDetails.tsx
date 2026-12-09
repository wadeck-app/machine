import { Notice, Text } from '@wadeck-app/dsl-ui';
import { StickyPanel } from './forks/StickyPanel.js';
import { TextRun } from './forks/TextRun.js';
import type { AllowedEntryData, AllowedMachineData } from './AllowedList.js';

const NO_COMMAND = 'No terminal command withdraws an entry of a per-peer list of an admin policy: `machine admin allow` edits the default list only.';
const USE_BUTTON = 'No terminal command withdraws an entry of a per-peer list of an admin policy; use the Delete button of the row.';

/** The secondary facts of an entry, reachable from the keyboard (a tooltip is not). */
export function AllowedEntryDetails({ row, machine }: { row: AllowedEntryData; machine: AllowedMachineData }) {
  return (
    <StickyPanel label={`Details of ${row.text}`}>
      <TextRun block>
        <Text tone="muted" text="List: " />
        {row.listTitle}
        <TextRun marginStart tone="muted" text="place" /> <Text text={`#${row.index}`} />
      </TextRun>
      {row.typed ? <Notice variant="default" label="Typed entry: the command is a template, each placeholder accepts only a value of its type." /> : null}
      {row.limitNote !== '' ? <Notice variant="default" label={row.limitNote} /> : null}
      {row.lastUsedNote !== '' ? <Notice variant="default" label={`Last used: ${row.lastUsedNote}`} /> : null}
      {machine.deliveryNote !== '' ? <Notice variant="default" label={machine.deliveryNote} /> : null}
      <TextRun block>
        <Text tone="muted" text="Withdraw it from a terminal: " />
        {row.removeCommand === '' ? (
          <Text tone="muted" text={machine.canEdit ? USE_BUTTON : NO_COMMAND} />
        ) : (
          <TextRun wrap="all">
            <Text mono size="sm" text={row.removeCommand} />
          </TextRun>
        )}
      </TextRun>
    </StickyPanel>
  );
}
