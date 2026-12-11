import React from 'react';
import { Badge, Text } from '@wadeck-app/dsl-ui';
import { PatternText } from './forks/PatternText.js';
import { LabelledStack } from './forks/LabelledStack.js';
import { TextRun } from './forks/TextRun.js';

// The Command cell of the unified table of the Requests page: ONE small component, so that what is shown of a command (today plain monospace text) changes in one place.
// A command is untrusted text (a notice comes from another machine, a caller wrote it): a text node only, never interpreted.

export interface CommandCellProps {
  /** The command, or the name of a set of commands. */
  text: string;
  /** A set of commands: how many it holds, the tool that asked, and how many of them accept a payload on stdin. */
  set?: { count: number; tool?: string; stdinCount: number };
  /** What goes under the command: the badges, the notes, the choice of what the Allow signs. */
  children?: React.ReactNode;
}

export function CommandCell({ text, set, children }: CommandCellProps) {
  return (
    <LabelledStack gap="1" shrinkable testId="command-cell">
      {set === undefined ? (
        // anywhere: a word with no space (an env assignment, a path) must not set the width of the column (#316).
        <TextRun testId="command-text" wrap="anywhere">
          <PatternText text={text} />
        </TextRun>
      ) : (
        <LabelledStack direction="row" wrap align="baseline" gapX="2">
          <Text weight="semibold" wrap="words" data={{ testid: 'command-text' }} text={text} />
          {/* Two texts, not one: a narrow cell wraps between the number and the tool, never inside the tool (check:layout at 1024 px). The space between keeps the text whole for a reader and a test. */}
          <Text size="xs" tone="muted" text={`${set.count} ${set.count === 1 ? 'command' : 'commands'}${set.tool !== undefined ? ',' : ''}`} />
          {set.tool !== undefined && (
            <>
              {' '}
              <Text size="xs" tone="muted" text={set.tool} />
            </>
          )}
          {/* Part of what the Allow signs: visible with the row closed. */}
          {set.stdinCount > 0 && <Badge label={`${set.stdinCount} accept${set.stdinCount === 1 ? 's' : ''} stdin`} variant="warning" tone="subtle" />}
        </LabelledStack>
      )}
      {children}
    </LabelledStack>
  );
}
