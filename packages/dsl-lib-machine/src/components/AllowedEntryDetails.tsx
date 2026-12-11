import { Notice, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { TextRun } from './forks/TextRun.js';
import type { AllowedEntryData, AllowedMachineData } from './AllowedList.js';

const NO_COMMAND = 'No terminal command withdraws an entry of a per-peer list of an admin policy: `machine admin allow` edits the default list only.';
const USE_BUTTON = 'No terminal command withdraws an entry of a per-peer list of an admin policy; use the Delete button of the row.';

/** The secondary facts of an entry, reachable from the keyboard (a tooltip is not). The DataTable expansion keeps it in view while the table scrolls sideways. */
export function AllowedEntryDetails({ row, machine }: { row: AllowedEntryData; machine: AllowedMachineData }) {
  return (
    <VerticalStack ariaLabel={`Details of ${row.text}`} gap="gap-1">
      <Text block size="sm" text="">
        <Text tone="muted" size="sm" text="List: " />
        {row.listTitle}
        <TextRun marginStart tone="muted" text="place" /> <Text size="sm" text={`#${row.index}`} />
      </Text>
      {row.typed ? <Notice variant="default" label="Typed entry: the command is a template, each placeholder accepts only a value of its type." /> : null}
      {row.limitNote !== '' ? <Notice variant="default" label={row.limitNote} /> : null}
      {row.lastUsedNote !== '' ? <Notice variant="default" label={`Last used: ${row.lastUsedNote}`} /> : null}
      {machine.deliveryNote !== '' ? <Notice variant="default" label={machine.deliveryNote} /> : null}
      <Text block size="sm" text="">
        <Text tone="muted" size="sm" text="Withdraw it from a terminal: " />
        {row.removeCommand === '' ? <Text tone="muted" size="sm" text={machine.canEdit ? USE_BUTTON : NO_COMMAND} /> : <Text mono size="sm" wrap="anywhere" text={row.removeCommand} />}
      </Text>
    </VerticalStack>
  );
}
