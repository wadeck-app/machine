import React from 'react';
import { ButtonAction, Card, HorizontalStack, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import type { AllowedEntryData } from './AllowedList.js';
import { DecideDetails } from './DecideDetails.js';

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
