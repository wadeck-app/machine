import React from 'react';
import { Badge, Text } from '@wadeck-app/dsl-ui';
import type { AllowSet } from '../lib/allowSetFlow.js';
import { setLeftText } from '../lib/allowSetText.js';
import { LabelledStack } from './forks/LabelledStack.js';
import { MachineName } from './MachineName.js';

/** Under this many seconds the countdown turns red. */
const URGENT_SECONDS = 60;

export interface AllowSetHeaderProps {
  set: AllowSet;
  /** The machine that holds the set when it is not this one (shown as "to <machine>"). */
  other: string | undefined;
  /** Seconds left before the set expires on the machine that holds it. */
  left: number;
}

/** The header of the card of a set: its name, who asked whom, the digest of the manifest and the time left. */
export function AllowSetHeader({ set, other, left }: AllowSetHeaderProps) {
  return (
    <LabelledStack direction="row" wrap align="baseline" justify="between" gapX="2" testId="set-header">
      <LabelledStack direction="row" wrap align="baseline" gapX="2">
        <Text size="base" weight="semibold" wrap="words" text={set.name} />
        {set.tool !== undefined && <Text size="sm" tone="muted" text={set.tool} />}
        <Text size="sm" tone="muted" text="from ">
          <MachineName name={set.peerText} />
          {other !== undefined && (
            <>
              <Text size="sm" tone="muted" text=" to " />
              <MachineName name={other} />
            </>
          )}
        </Text>
        <Text mono size="xs" tone="muted" text={`digest ${set.digest}`} />
      </LabelledStack>
      <Badge label={setLeftText(left)} variant={left <= URGENT_SECONDS ? 'danger' : 'warning'} tone="subtle" />
    </LabelledStack>
  );
}
