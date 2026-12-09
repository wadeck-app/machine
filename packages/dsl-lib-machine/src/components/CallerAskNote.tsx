import React from 'react';
import { Notice, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { askRisk, askSummary, type CallerAsk } from '../lib/callerAsk.js';
import { LabelledStack } from './forks/LabelledStack.js';

export interface CallerAskNoteProps {
  ask: CallerAsk;
  /** `card`: under the command of a held request; `dialog`: in the Allow dialog, where the lifetime selector starts from it. */
  where: 'card' | 'dialog';
  /** Show the warning line for a risky ask. The card flags it by a badge BEFORE the click and leaves it out of its Details. Default true. */
  warning?: boolean;
}

/**
 * What the CALLER of `machine run` asked the owner for (decision 96), apart from anything the owner decides. UNTRUSTED text: only text nodes, never markup
 * (T-42). A permanent or large ask gets a warning with one line saying it was the caller's wish: the pre-filled lifetime must not be rubber-stamped.
 * Nothing here is applied: the owner edits the lifetime and signs.
 */
export function CallerAskNote({ ask, where, warning = true }: CallerAskNoteProps) {
  const risk = askRisk(ask);
  // In the dialog the consequence sentence already says what the Allow widens: the ask and its warning are ONE paragraph of normal text (decision 124), no second coloured box.
  if (where === 'dialog') {
    return (
      <LabelledStack as="p" direction="block">
        <LabelledStack as="span" direction="block" testId="caller-ask"><Text size="sm" text={`Requested by the caller: ${askSummary(ask)}. The lifetime below starts from it: change it if you want another.`} /></LabelledStack>
        {warning && risk !== undefined && (
          <>
            {' '}
            <LabelledStack as="span" direction="block" testId="caller-ask-warning" role="note"><Text size="sm" text={`Warning: ${risk} was asked by the caller, not decided by you. Check it before you sign.`} /></LabelledStack>
          </>
        )}
      </LabelledStack>
    );
  }
  return (
    <VerticalStack gap="gap-1">
      <LabelledStack direction="block" testId="caller-ask">
        <Notice
          variant="default"
          label={`Requested by the caller (not your decision): ${askSummary(ask)}. Allow starts from it and you can change it; nothing is applied until you sign.`}
        />
      </LabelledStack>
      {warning && risk !== undefined && (
        <LabelledStack direction="block" testId="caller-ask-warning" role="note">
          <Notice variant="warning" label={`Warning: ${risk} was asked by the caller, not decided by you. Check it before you sign.`} />
        </LabelledStack>
      )}
    </VerticalStack>
  );
}
