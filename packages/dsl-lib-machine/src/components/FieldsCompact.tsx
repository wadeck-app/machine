import React from 'react';
import { Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { fieldRules, ROW_FIELDS, type InputField } from '@wadeck-app/machine-core/src/inputFields.js';

/** The first fields of a list and how many more there are, for a table cell. */
export function FieldsCompact({ fields, cut }: { fields: readonly InputField[]; cut: boolean }) {
  const lines = fieldRules(fields);
  return (
    <VerticalStack gap="gap-0">
      {lines.slice(0, ROW_FIELDS).map((l) => (
        // Narrow window: one line per field, cut at 128 px (tooltip on hover, full list in the open row). Otherwise the line takes the room it needs.
        <Text key={l.key} mono size="xs" {...(cut ? { truncate: true, maxWidth: '3xs' as const } : {})} text={l.text} />
      ))}
      {lines.length > ROW_FIELDS && <Text mono size="xs" tone="muted" text={`+${lines.length - ROW_FIELDS} more fields`} />}
    </VerticalStack>
  );
}
