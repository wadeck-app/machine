import React from 'react';
import { CompactSelect, HorizontalStack, Text } from '@wadeck-app/dsl-ui';
import { ALLOW_LIFETIME_OPTIONS } from '../lib/allowLifetimePref.js';

// "Allow for": the lifetime the Allow icon of every row signs with, in the header of the table at the right (the same lifetimes as the batch bar).
// It no longer pushes itself to the end: the row that holds it gives it the `end` item size.

export interface AllowLifetimeSelectProps {
  value: string;
  onChange: (id: string) => void;
}

const OPTIONS = ALLOW_LIFETIME_OPTIONS.map((o) => ({ value: o.value, label: o.label }));

export function AllowLifetimeSelect({ value, onChange }: AllowLifetimeSelectProps) {
  return (
    <HorizontalStack align="items-center" gap="gap-2">
      <Text size="sm" tone="muted" text="Allow for" />
      <CompactSelect size="sm" ariaLabel="Allow for" tooltip="How long the Allow icon of a row allows the command: the same choice as the Allow of the batch bar" value={value} options={OPTIONS} onChange={onChange} />
    </HorizontalStack>
  );
}
