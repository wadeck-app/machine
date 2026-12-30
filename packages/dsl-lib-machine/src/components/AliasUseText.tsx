import React from 'react';
import { splitAliasUse } from '../lib/aliasUse.js';
import { AliasTag } from './AliasTag.js';
import { PatternText } from './PatternText.js';

/** The text of an entry: the command with each `<@name>` token replaced by its tag. The other parts keep the typed-placeholder chips. */
export function AliasUseText({ text, expanded }: { text: string; expanded?: string | undefined }) {
  const parts = splitAliasUse(text);
  return (
    <>
      {parts.map((p, i) => (p.kind === 'alias' ? <AliasTag key={i} name={p.name} expanded={expanded} /> : <PatternText key={i} size="sm" text={p.text} />))}
    </>
  );
}
