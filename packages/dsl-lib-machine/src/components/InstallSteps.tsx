import React from 'react';
import { Collapsible, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { installSteps } from '../lib/signer/guide.js';
import { LabelledStack } from './forks/LabelledStack.js';

// The "Install the extension" fold with the steps of `installSteps`: the ONE place that lays them out (the blocking notice of a signing dialog and the status
// line of every page use it).

export interface InstallStepsProps {
  /** The address of this page, the origin the extension is built for. */
  origin: string;
  extensionFolder?: string | undefined;
}

export function InstallSteps({ origin, extensionFolder }: InstallStepsProps) {
  return (
    <Collapsible title="Install the extension">
      <VerticalStack gap="gap-1">
        {installSteps(origin, extensionFolder).map((step) => (
          <LabelledStack as="p" direction="block" key={step}>
            <Text size="sm" text={step} />
          </LabelledStack>
        ))}
      </VerticalStack>
    </Collapsible>
  );
}
