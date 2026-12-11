import React from 'react';
import { Switch, Notice, Tooltip, VerticalStack } from '@wadeck-app/dsl-ui';
import { TextRun } from './forks/TextRun.js';

export interface SaferModeSwitchProps {
  value: boolean;
  onChange: (on: boolean) => void;
  /** Why the choice is not remembered (the storage refused or held a foreign value): one short line. */
  problem?: string | undefined;
}

// 12 words at most (word budget of the page).
const TITLE = 'On: permanent, 50+ calls or over 7 days needs a second click.';

/** The switch `Safer mode: confirm risky lifetimes` of the Requests page (off by default): the dsl-ui Switch (role=switch), not a checkbox. */
export function SaferModeSwitch({ value, onChange, problem }: SaferModeSwitchProps) {
  return (
    <VerticalStack gap="gap-1">
      <Tooltip content={TITLE} maxWidth="md">
        {/* A span: the Switch does not take the aria-describedby of the tooltip. */}
        <TextRun>
          <Switch label="Safer mode: confirm risky lifetimes" checked={value} onChange={onChange} size="sm" />
        </TextRun>
      </Tooltip>
      {problem !== undefined && problem !== '' && <Notice variant="danger" label={problem} />}
    </VerticalStack>
  );
}
