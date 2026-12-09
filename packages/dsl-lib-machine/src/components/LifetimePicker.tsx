import React from 'react';
import { FieldSelect, Notice } from '@wadeck-app/dsl-ui';
import { LabelledStack } from './forks/LabelledStack.js';
import { LIFETIME_PRESETS, type LifetimeChoice, type LifetimeKind } from '../lib/lifetimeChoice.js';
import { CustomLifetimeFields } from './CustomLifetimeFields.js';

// The lifetime choice of an Allow (once, a preset duration, permanent, custom): the same controls in the confirmation dialog and in the inline forms.
// The "Custom" form is the shared CustomLifetimeFields.

const OPTIONS = LIFETIME_PRESETS.map((p) => ({ value: p.kind, label: p.label }));

export interface LifetimePickerProps {
  choice: LifetimeChoice;
  onChange: (choice: LifetimeChoice) => void;
  /** True while the signature is made. */
  busy?: boolean;
  /** The label of the select. Default "How long is it allowed?". */
  label?: string;
  /** True: no explanatory note under "Once" (the dialog says it in its one sentence). Default false. */
  quiet?: boolean;
}

export function LifetimePicker({ choice, onChange, busy = false, label = 'How long is it allowed?', quiet = false }: LifetimePickerProps) {
  return (
    <LabelledStack gap="2" testId="lifetime-picker">
      <FieldSelect label={label} value={choice.kind} onChange={(v) => onChange({ ...choice, kind: v as LifetimeKind })} options={OPTIONS} disabled={busy} />
      <CustomLifetimeFields choice={choice} onChange={onChange} disabled={busy} size="md" />
      {choice.kind === 'once' && !quiet && <Notice variant="default" label="The command runs once, then the next identical request is refused (or held) again." />}
    </LabelledStack>
  );
}
