import React from 'react';
import { Collapsible, Notice, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { foldRefusal } from '../lib/commandText.js';
import { CommandNotice } from './CommandNotice.js';
import { LabelledStack } from './forks/LabelledStack.js';
import { TextRun } from './forks/TextRun.js';

/**
 * A refusal of the daemon, as a danger alert: the cause in the box, the fix (the sentences with a command, in monospace) under it, and the rest (what was and was not done) folded in
 * Details, as DetailedNotice does. A message that cannot be cut safely (see foldRefusal) is shown whole.
 */
export function RefusalNotice({ message }: { message: string }) {
  const folded = foldRefusal(message);
  if (folded === undefined) {
    return <CommandNotice variant="danger" label={message} />;
  }
  return (
    <VerticalStack gap="gap-1">
      <Notice variant="danger" label={folded.cause} />
      {folded.fix.map((sentence, i) => (
        <LabelledStack as="p" direction="block" key={i} breakWords="words" textSm>
          <Text inlineCode text={sentence} />
        </LabelledStack>
      ))}
      <Collapsible title="Details">
        <VerticalStack gap="gap-1">
          {folded.rest.map((line, i) => (
            <TextRun key={i} block wrap="words">
              <Text mono size="xs" text={line} />
            </TextRun>
          ))}
        </VerticalStack>
      </Collapsible>
    </VerticalStack>
  );
}
