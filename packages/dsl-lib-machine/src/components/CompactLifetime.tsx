import React from 'react';
import { CompactSelect } from '@wadeck-app/dsl-ui';
import { LIFETIME_PRESETS, type LifetimeChoice, type LifetimeKind } from '../lib/lifetimeChoice.js';

// The lifetime of an Allow as ONE small select on the row of the buttons of a card (the default is visible, changeable before the click). The form of
// "Custom" is NOT here: CustomLifetimeFields sits on its own line under the row of the buttons. The long explanation of each lifetime is in the Details of the card.

export interface CompactLifetimeProps {
  /** Names the select for a screen reader and a test ("Lifetime"). */
  label?: string;
  choice: LifetimeChoice;
  onChange: (choice: LifetimeChoice) => void;
  disabled?: boolean;
}

const PRESET_OPTIONS = LIFETIME_PRESETS.map((p) => ({ value: p.kind, label: p.label }));

export function CompactLifetime({ label = 'Lifetime', choice, onChange, disabled = false }: CompactLifetimeProps) {
  return <CompactSelect size="sm" ariaLabel={label} tooltip="How long the entry is allowed" value={choice.kind} options={PRESET_OPTIONS} disabled={disabled} onChange={(v) => onChange({ ...choice, kind: v as LifetimeKind })} />;
}
