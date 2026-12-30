import React from 'react';
import { Badge, Text, Tooltip, VerticalStack } from '@wadeck-app/dsl-ui';

// The tag of a command alias an entry uses, in place of its `<@name>` token (chosen over four other looks, 2026-12-20). Orange, so never the blue of the pattern chips <id:name>; the name is in the label.

export interface AliasTagProps {
  name: string;
  /** What the alias runs, when the page knows it (the tooltip says it). */
  expanded?: string | undefined;
}

export function AliasTag({ name, expanded }: AliasTagProps) {
  // Short on purpose: the entry already shows what it expands to; the path, when given, is code.
  const tip = (
    <VerticalStack gap="gap-1">
      <Text size="sm" text={`Alias <@${name}>: this entry changes with it.`} />
      {expanded !== undefined && <Text mono size="xs" wrap="anywhere" text={expanded} />}
    </VerticalStack>
  );
  return (
    <Tooltip content={tip}>
      <Badge data={{ testid: 'alias-tag' }} focusable label={`<@${name}>`} hue="orange" />
    </Tooltip>
  );
}
