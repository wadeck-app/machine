import React from 'react';
import { ButtonAction, HorizontalStack, VerticalStack } from '@wadeck-app/dsl-ui';
import type { AllowedEntryData } from './AllowedList.js';
import { FactLines } from './FactLines.js';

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
