import React from 'react';
import { RadioGroup, Notice } from '@wadeck-app/dsl-ui';
import type { AllowStyle } from '../lib/allowStyle.js';

export interface AllowStyleSwitchProps {
  value: AllowStyle;
  onChange: (style: AllowStyle) => void;
  /** Why the choice is not remembered (the storage refused or held a foreign value): one short line. */
  problem?: string | undefined;
}

// The dot of the checked radio is an inline span (h-2.5 w-2.5) inside the block indicator of dsl-ui 2026.12.1-445: a browser draws it 0 x 0 and the checked option looks
// like an empty ring. Making it a block gives it its size. To remove when dsl-ui draws the dot itself (a request to dsl-owner).
const DOT_AS_BLOCK = '[&_[role=radio]>span>span]:block';

const OPTIONS = [
  { value: 'dialog', label: 'Dialog' },
  { value: 'inline', label: 'Inline' },
];

/**
 * The choice `Allow style: Dialog | Inline` of the Requests page: how Allow asks (a confirmation dialog, or a form in the card). The dsl-ui RadioGroup
 * (a radiogroup: Tab reaches the checked option, the arrows move and choose). The checked option shows a filled dot in its ring.
 */
export function AllowStyleSwitch({ value, onChange, problem }: AllowStyleSwitchProps) {
  return (
    <div className={`flex flex-col gap-1 ${DOT_AS_BLOCK}`}>
      <RadioGroup label="Allow style" orientation="horizontal" options={OPTIONS} value={value} onChange={(v) => onChange(v as AllowStyle)} />
      {problem !== undefined && problem !== '' && <Notice variant="danger" label={problem} />}
    </div>
  );
}
