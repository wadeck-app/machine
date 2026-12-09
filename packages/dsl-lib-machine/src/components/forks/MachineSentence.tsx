import React from 'react';
import { MachineText } from '../MachineText.js';

/**
 * @fork
 * @upstream none
 * @lacks a sentence made of plain words and machine names in monospace, as ONE paragraph; Text takes a string only, so words and names cannot share a run, and a stack of Text items puts a gap before every punctuation mark
 * @considered Text, HorizontalStack, Markdown
 */

// A paragraph of the explanation under a request: the words stay in one run and every machine name of `names` is a MachineName (monospace). Text nodes only: the sentence
// is built from data of the daemon, never interpreted as markup. `status` makes it a polite live region (a change is announced).

export interface MachineSentenceProps {
  text: string;
  names: ReadonlyArray<string>;
  /** `muted` is a secondary sentence, `default` the one the owner must read. */
  tone?: 'default' | 'muted';
  status?: boolean;
  testId?: string;
}

export function MachineSentence({ text, names, tone = 'muted', status = false, testId }: MachineSentenceProps) {
  return (
    <p className={`m-0 text-xs ${tone === 'muted' ? 'text-muted' : ''}`} {...(status ? { role: 'status' } : {})} {...(testId !== undefined ? { 'data-testid': testId } : {})}>
      <MachineText text={text} names={names} />
    </p>
  );
}
