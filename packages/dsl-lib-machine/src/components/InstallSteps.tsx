import React from 'react';
import { Collapsible } from '@wadeck-app/dsl-ui';
import { InstallStepList } from './InstallStepList.js';

// The "Install the extension" fold with the steps of `installSteps` (the blocking notice of a signing dialog uses it).

export interface InstallStepsProps {
  /** The address of this page, the origin the extension is built for. */
  origin: string;
  extensionFolder?: string | undefined;
}

export function InstallSteps({ origin, extensionFolder }: InstallStepsProps) {
  return (
    <Collapsible title="Install the extension">
      <InstallStepList origin={origin} extensionFolder={extensionFolder} />
    </Collapsible>
  );
}
