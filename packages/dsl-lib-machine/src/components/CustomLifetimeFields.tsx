import React from 'react';
import { CompactSelect, FieldText, HorizontalStack, Notice, VerticalStack } from '@wadeck-app/dsl-ui';
import { LabelledStack } from './forks/LabelledStack.js';
import { lifetimeInput, type LifetimeChoice } from '../lib/lifetimeChoice.js';

// The "Custom" lifetime form, shared by the held card, the Allow dialog, the batch bar and the Allowed "Change lifetime" dialog: ONE compact line under the
// lifetime select (what to limit by, then a short field whose format is the help text under it, never in its label), then the validation message.
// Nothing is rendered unless the choice is "Custom" (or the owner has a problem to show).

export interface CustomLifetimeFieldsProps {
  choice: LifetimeChoice;
  onChange: (choice: LifetimeChoice) => void;
  disabled?: boolean;
  /** A message the owner must read (an invalid custom lifetime found at the click). Shown instead of the one found while typing. */
  problem?: string | null;
  /** `sm` (default) next to the compact select of a card; `md` in a dialog under a standard field. */
  size?: 'sm' | 'md';
}

const KINDS = [
  { value: 'duration', label: 'For a duration' },
  { value: 'calls', label: 'For a number of calls' },
];

export function CustomLifetimeFields({ choice, onChange, disabled = false, problem = null, size = 'sm' }: CustomLifetimeFieldsProps) {
  const custom = choice.kind === 'custom';
  const resolution = lifetimeInput(choice);
  const typed = custom && !resolution.ok && choice.customText.trim() !== '' ? resolution.message : null;
  const shown = problem ?? typed;
  if (!custom && shown === null) return null;
  const calls = choice.customKind === 'calls';
  return (
    <VerticalStack gap="gap-1">
      {custom && (
        <HorizontalStack gap="gap-2" align="items-start" wrap>
          <CompactSelect size={size} ariaLabel="Limit by" value={choice.customKind} options={KINDS} disabled={disabled} onChange={(v) => onChange({ ...choice, customKind: v as 'calls' | 'duration', customText: '' })} />
          <LabelledStack direction="block" width="48">
            <FieldText
              size={size}
              hideLabel
              label={calls ? 'Number of calls' : 'Duration'}
              helpText={calls ? '1 to 10000' : 'e.g. 30m, 2h, 7d, max 365d'}
              placeholder={calls ? '10' : '30m'}
              name="machine-allow-lifetime"
              autoComplete="off"
              value={choice.customText}
              disabled={disabled}
              onChange={(v) => onChange({ ...choice, customText: v })}
            />
          </LabelledStack>
        </HorizontalStack>
      )}
      {shown !== null && <Notice variant="danger" label={shown} />}
    </VerticalStack>
  );
}
