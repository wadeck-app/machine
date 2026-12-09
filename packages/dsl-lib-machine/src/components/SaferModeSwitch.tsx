import React from 'react';
import { Switch, Notice, Tooltip } from '@wadeck-app/dsl-ui';

export interface SaferModeSwitchProps {
  value: boolean;
  onChange: (on: boolean) => void;
  /** Why the choice is not remembered (the storage refused or held a foreign value): one short line. */
  problem?: string | undefined;
}

const TITLE = 'Off: Allow signs in one click for every lifetime. On: a permanent, 50 calls or more, or over 7 days lifetime needs a second click (Confirm allow).';

/** The switch `Safer mode: confirm risky lifetimes` of the Requests page (off by default): the dsl-ui Switch (role=switch), not a checkbox. */
export function SaferModeSwitch({ value, onChange, problem }: SaferModeSwitchProps) {
  return (
    <div className="flex flex-col gap-1">
      <Tooltip content={TITLE} maxWidth="md">
        {/* A span: the Switch does not take the aria-describedby of the tooltip. */}
        <span>
          <Switch label="Safer mode: confirm risky lifetimes" checked={value} onChange={onChange} size="sm" />
        </span>
      </Tooltip>
      {problem !== undefined && problem !== '' && <Notice variant="danger" label={problem} />}
    </div>
  );
}
