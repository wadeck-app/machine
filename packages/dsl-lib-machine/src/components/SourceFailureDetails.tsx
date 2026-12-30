import React from 'react';
import { ButtonAction, Collapsible, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import type { FailureView } from '../lib/loadFailure.js';

export function SourceFailureDetails({ view, onCopyCommand }: { view: FailureView; onCopyCommand: (() => void) | undefined }) {
  return (
    <Collapsible title="Details">
      <VerticalStack gap="gap-2">
        {view.command !== undefined && (
          <Text mono size="xs" block wrap="anywhere" text={view.command} />
        )}
        {onCopyCommand !== undefined && <ButtonAction label="Copy command" variant="neutral" size="xs" onClick={onCopyCommand} />}
        <Text mono size="xs" block wrap="words" text={view.details} />
      </VerticalStack>
    </Collapsible>
  );
}
