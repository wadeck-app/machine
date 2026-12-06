import React from 'react';
import { RadioGroup, Notice } from '@wadeck-app/dsl-ui';
import type { AllowStyle } from '../lib/allowStyle.js';

export interface AllowStyleSwitchProps {
  value: AllowStyle;
  onChange: (style: AllowStyle) => void;
  /** Why the choice is not remembered (the storage refused or held a foreign value): one short line. */
  problem?: string | undefined;
}

// dsl-ui 2026.12.1-445 (components/controls/RadioGroup.js) draws the checked radio as: <button role=radio class="h-4 w-4 border-2 inline-flex items-center justify-center">
// <span (Radix Indicator)><span class="h-2.5 w-2.5 rounded-full ..."/></span></button>. The dot is an INLINE span: width and height are ignored (it looked like an empty ring)
// and, once it is made a block, its place still depends on the flex item and line box around it, which rounds differently at a browser zoom such as 110 percent
// (the dot was off-centre). Here the ring is the positioning context, the indicator span has no box of its own and the dot is centred by inset and translate,
// which does not depend on the pixel ratio. To remove when dsl-ui does it itself (a request to dsl-owner).
// Written in full: the Tailwind scanner of the lib reads class names as literals.
// @formatter:off
const DOT_CENTRED =
  '[&_[role=radio]]:relative [&_[role=radio]>span]:contents ' +
  '[&_[role=radio]>span>span]:block [&_[role=radio]>span>span]:absolute [&_[role=radio]>span>span]:left-1/2 [&_[role=radio]>span>span]:top-1/2 ' +
  '[&_[role=radio]>span>span]:-translate-x-1/2 [&_[role=radio]>span>span]:-translate-y-1/2';
// @formatter:on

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
    <div className={`flex flex-col gap-1 ${DOT_CENTRED}`}>
      <RadioGroup label="Allow style" orientation="horizontal" options={OPTIONS} value={value} onChange={(v) => onChange(v as AllowStyle)} />
      {problem !== undefined && problem !== '' && <Notice variant="danger" label={problem} />}
    </div>
  );
}
