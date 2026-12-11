import React from 'react';
import { CompactSelect, Text } from '@wadeck-app/dsl-ui';
import { ALLOW_LIFETIME_OPTIONS } from '../lib/allowLifetimePref.js';
import { LabelledStack } from './forks/LabelledStack.js';

// "Allow for": the lifetime the Allow icon of every row signs with, in the header of the table at the right (the same lifetimes as the batch bar).

export interface AllowLifetimeSelectProps {
  value: string;
  onChange: (id: string) => void;
}

const OPTIONS = ALLOW_LIFETIME_OPTIONS.map((o) => ({ value: o.value, label: o.label }));

export function AllowLifetimeSelect({ value, onChange }: AllowLifetimeSelectProps) {
  return (
    <LabelledStack direction="row" align="center" gap="2" pushEnd>
      <Text size="sm" tone="muted" text="Allow for" />
      <CompactSelect size="sm" ariaLabel="Allow for" tooltip="How long the Allow icon of a row allows the command: the same choice as the Allow of the batch bar" value={value} options={OPTIONS} onChange={onChange} />
    </LabelledStack>
  );
}
