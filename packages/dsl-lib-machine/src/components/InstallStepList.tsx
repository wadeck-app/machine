import React, { useEffect } from 'react';
import { CodeBlock, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { installSteps, updateSteps } from '../lib/signer/guide.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { useSignerRoute } from './useSignerRoute.js';
import { LabelledStack } from './forks/LabelledStack.js';

// The bare steps of `installSteps`: the ONE place that lays them out. `InstallSteps` folds them behind "Install the extension" (the blocking notice of a signing
// dialog); the status line of every page puts them in its own Install disclosure. It asks the machine module once where to build (absolute folders, copyable).

export interface InstallStepListProps {
  /** The address of this page, the origin the extension is built for. */
  origin: string;
  /** A folder given by the owner; default: the one the machine module gave. */
  extensionFolder?: string | undefined;
  /** `update`: the extension is already loaded, only rebuild and reload (default `install`). */
  mode?: 'install' | 'update';
}

export function InstallStepList({ origin, extensionFolder, mode = 'install' }: InstallStepListProps) {
  const route = useSignerRoute();
  useEffect(() => {
    void signerRoute.loadInstall();
  }, []);
  const steps = (mode === 'update' ? updateSteps : installSteps)(origin, { outFolder: extensionFolder ?? route.extensionFolder, repoRoot: route.repoRoot, problem: route.installProblem });
  return (
    <VerticalStack gap="gap-1">
      {steps.map((step) => (
        <React.Fragment key={step.text}>
          <LabelledStack as="p" direction="block">
            <Text size="sm" tone={step.warning === true ? 'danger' : undefined} text={step.text} />
          </LabelledStack>
          {step.code !== undefined && <CodeBlock wrap copyPlacement="end" ariaLabel={step.text} text={step.code} />}
          {step.seen !== undefined && <Text size="sm" tone="muted" text={`You should see: ${step.seen}`} />}
        </React.Fragment>
      ))}
    </VerticalStack>
  );
}
