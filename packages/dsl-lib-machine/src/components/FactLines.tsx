import React from 'react';
import { Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { detailFacts } from '../lib/allowedDetail.js';
import type { AllowedEntryData } from './AllowedList.js';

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
