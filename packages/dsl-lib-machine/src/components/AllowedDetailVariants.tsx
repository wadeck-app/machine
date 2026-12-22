import { Badge, ButtonAction, Card, HorizontalStack, Text, Tooltip, VerticalStack } from '@wadeck-app/dsl-ui';
import { detailFacts, summaryParts, whoCanRun, withdrawHint } from '../lib/allowedDetail.js';
import type { AllowedEntryData } from './AllowedList.js';

// The pieces of the A/B variants `allowed-detail` (see allowedDetailVariant.ts). Standard dsl-ui components only.

/** Variants `lean` and `decide`: one short line per fact, label muted. */
export function FactLines({ row, canEdit }: { row: AllowedEntryData; canEdit: boolean }) {
  return (
    <VerticalStack ariaLabel={`Details of ${row.text}`} gap="gap-0.5">
      {detailFacts(row, canEdit).map((f) => (
        <Text key={f.label} block size="sm" text="">
          <Text tone="muted" size="sm" text={`${f.label}: `} />
          <Text size="sm" mono={f.mono === true} wrap="anywhere" text={f.value} />
        </Text>
      ))}
    </VerticalStack>
  );
}

/** Variant `decide`: the facts, then the two decisions of the row (only where this machine can sign). */
export function DecideDetails({ row, canEdit, onAction }: { row: AllowedEntryData; canEdit: boolean; onAction: (action: 'lifetime' | 'delete', row: AllowedEntryData) => void }) {
  return (
    <VerticalStack gap="gap-2">
      <FactLines row={row} canEdit={canEdit} />
      {canEdit ? (
        <HorizontalStack gap="gap-2" align="items-center">
          <ButtonAction label="Change lifetime" ariaLabel={`Change lifetime of ${row.text}`} size="xs" variant="neutral" onClick={() => onAction('lifetime', row)} />
          <ButtonAction label="Delete" ariaLabel={`Delete ${row.text}`} size="xs" variant="danger-outline" onClick={() => onAction('delete', row)} />
        </HorizontalStack>
      ) : null}
    </VerticalStack>
  );
}

/** Variant `line`: the muted summary under the command, with the withdraw hint in its tooltip. */
export function SummaryLine({ row, canEdit }: { row: AllowedEntryData; canEdit: boolean }) {
  const hint = withdrawHint(row, canEdit);
  const withdraw = hint === undefined ? '' : ` Withdraw: ${'command' in hint ? hint.command : hint.reason}.`;
  return (
    <Tooltip content={`${row.listTitle}, place #${row.index}.${withdraw}`}>
      <Text block size="sm" tone="muted" text={summaryParts(row).join(' | ')} />
    </Tooltip>
  );
}

/** Variant `chips`: who may run the entry, the details in the tooltip. */
export function WhoBadge({ row, canEdit }: { row: AllowedEntryData; canEdit: boolean }) {
  const hint = withdrawHint(row, canEdit);
  const withdraw = hint === undefined ? '' : ` Withdraw: ${'command' in hint ? hint.command : hint.reason}.`;
  return <Badge label={row.peerName === '' ? 'every peer' : whoCanRun(row)} variant="default" tone="subtle" focusable title={`${row.listTitle}, place #${row.index}.${withdraw}`} />;
}

/** Variant `panel`: the facts and the actions of the row picked, beside the table. */
export function DetailPanel({ row, canEdit, onAction, onClose }: { row: AllowedEntryData; canEdit: boolean; onAction: (action: 'lifetime' | 'delete', row: AllowedEntryData) => void; onClose: () => void }) {
  return (
    <Card padding="sm" border>
      <VerticalStack as="section" ariaLabel={`Panel of ${row.text}`} gap="gap-2">
        <Text block mono size="sm" wrap="anywhere" text={row.text} />
        <DecideDetails row={row} canEdit={canEdit} onAction={onAction} />
        <HorizontalStack justify="justify-end">
          <ButtonAction label="Close" ariaLabel="Close the panel" size="xs" variant="ghost" onClick={onClose} />
        </HorizontalStack>
      </VerticalStack>
    </Card>
  );
}
