import React from 'react';
import { CompactSelect, InfoTip, Text } from '@wadeck-app/dsl-ui';
import { PatternText } from './forks/PatternText.js';
import { genericOf, previewLine, type AllowScope } from '../lib/genericAllow.js';
import { LabelledStack } from './forks/LabelledStack.js';
import { TextRun } from './forks/TextRun.js';

// The choice of a read-only request that has a generic form (user rule 2026-12-05): "Allow as" the template that stands for every variant, or the exact
// command. The generic one is pre-selected; the preview says what it accepts and refuses. Nothing here signs: the Allow button does, as always.

export interface GenericScopeProps {
  row: { shell?: string; command: string; renewal?: unknown; commandTruncated?: boolean };
  scope: AllowScope;
  onChange: (scope: AllowScope) => void;
  disabled?: boolean;
}

/** Renders nothing when the request has no generic form. */
export function GenericScope({ row, scope, onChange, disabled = false }: GenericScopeProps) {
  const proposal = genericOf(row);
  if (proposal === undefined) {
    return null;
  }
  const options = [
    { value: 'generic', label: `Any: ${proposal.template}` },
    { value: 'exact', label: `Only: ${row.command}` },
  ];
  const parameters = proposal.paramTypes.map((p) => `${p.label}: ${p.accepts}`).join('. ');
  return (
    <LabelledStack gap="0.5" shrinkable>
      <LabelledStack direction="row" wrap align="center" gap="1" shrinkable>
        <CompactSelect size="sm" ariaLabel="Allow as" tooltip="Allow every variant of this read-only command, or only the one asked" value={scope} options={options} disabled={disabled} onChange={(v) => onChange(v as AllowScope)} />
        <InfoTip label="About: Allow as" text={`The generic entry accepts only what its types accept, nothing else. ${parameters}.`} />
      </LabelledStack>
      {scope === 'generic' && (
        <TextRun testId="generic-preview" wrap="words">
          <PatternText size="xs" text={proposal.template} />{' '}
          <Text tone="muted" size="xs" text={previewLine(proposal)} />
        </TextRun>
      )}
    </LabelledStack>
  );
}
