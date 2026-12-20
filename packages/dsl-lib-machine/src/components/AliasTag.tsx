import React from 'react';
import { Badge, Text, Tooltip, VerticalStack } from '@wadeck-app/dsl-ui';
import { splitAliasUse } from '../lib/aliasUse.js';
import { PatternText } from './PatternText.js';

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

/** The text of an entry: the command with each `<@name>` token replaced by its tag. The other parts keep the typed-placeholder chips. */
export function AliasUseText({ text, expanded }: { text: string; expanded?: string | undefined }) {
  const parts = splitAliasUse(text);
  return (
    <>
      {parts.map((p, i) => (p.kind === 'alias' ? <AliasTag key={i} name={p.name} expanded={expanded} /> : <PatternText key={i} size="sm" text={p.text} />))}
    </>
  );
}
