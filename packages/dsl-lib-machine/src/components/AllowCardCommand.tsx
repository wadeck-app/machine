import React from 'react';
import { HorizontalStack, Tooltip } from '@wadeck-app/dsl-ui';
import { PatternText } from './PatternText.js';

export function AllowCardCommand({ command }: { command: string }) {
  return (
    <HorizontalStack gap="gap-2" align="items-center">
      <Tooltip content={command} maxWidth="md" describe={false} shrinkable>
        <PatternText size="sm" text={command} truncate />
      </Tooltip>
    </HorizontalStack>
  );
}
