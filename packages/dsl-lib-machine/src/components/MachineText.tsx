import React from 'react';
import { Text } from '@wadeck-app/dsl-ui';

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export interface MachineTextProps {
  text: string;
  names: ReadonlyArray<string>;
  /** The tone of the plain words (a machine name keeps the default tone). */
  tone?: 'default' | 'muted';
  /** The size of the whole sentence: a child Text inherits nothing, so it is passed to every piece. */
  size?: 'inherit' | 'xs' | 'sm';
}

/**
 * A sentence built elsewhere, with every occurrence of the given machine names in monospace: ONE dsl-ui Text (the plain words) followed by child Texts (the names and the
 * words between them). Text nodes only: the sentence comes from data, it is never interpreted as markup.
 */
export function MachineText({ text, names, tone, size }: MachineTextProps) {
  const style = { ...(tone !== undefined ? { tone } : {}), ...(size !== undefined ? { size } : {}) };
  const known = names.filter((n) => n !== '').sort((a, b) => b.length - a.length);
  if (known.length === 0) {
    return <Text text={text} {...style} />;
  }
  // A capturing split keeps the matched names at the odd indexes; the first piece (possibly empty) is the leading words of the run, then names (even indexes of `rest`) and words alternate.
  const [leading = '', ...rest] = text.split(new RegExp(`(${known.map(escapeRegExp).join('|')})`));
  return (
    <Text text={leading} {...style}>
      {rest.map((part, i) => (part === '' ? null : i % 2 === 0 ? <Text key={i} mono text={part} {...(size !== undefined ? { size } : {})} /> : <Text key={i} text={part} {...style} />))}
    </Text>
  );
}
