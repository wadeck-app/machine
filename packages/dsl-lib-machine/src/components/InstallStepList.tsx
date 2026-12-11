import React from 'react';
import { Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { installSteps } from '../lib/signer/guide.js';
import { LabelledStack } from './forks/LabelledStack.js';

// The bare steps of `installSteps`: the ONE place that lays them out. `InstallSteps` folds them behind "Install the extension" (the blocking notice of a signing
// dialog); the status line of every page puts them in its own Install disclosure.

export interface InstallStepListProps {
  /** The address of this page, the origin the extension is built for. */
  origin: string;
  extensionFolder?: string | undefined;
}

export function InstallStepList({ origin, extensionFolder }: InstallStepListProps) {
  return (
    <VerticalStack gap="gap-1">
      {installSteps(origin, extensionFolder).map((step) => (
        <LabelledStack as="p" direction="block" key={step}>
          <Text size="sm" text={step} />
        </LabelledStack>
      ))}
    </VerticalStack>
  );
}
