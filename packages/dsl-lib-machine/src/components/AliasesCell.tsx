import React from 'react';
import { HorizontalStack, Text, Tooltip } from '@wadeck-app/dsl-ui';
import { aliasesSummary } from '../lib/aliasesSummary.js';

export function AliasesCell({ text }: { text: string }) {
  const { first, more } = aliasesSummary(text);
  return (
    <Tooltip content={text === '' ? undefined : text} maxWidth="md" describe={false}>
      <HorizontalStack gap="gap-1" align="items-center" itemSizes={[undefined, 'auto']}>
        <Text text={first} truncate maxWidth="4xs" />
        {more > 0 && <Text size="xs" tone="muted" text={`+${more}`} />}
      </HorizontalStack>
    </Tooltip>
  );
}
