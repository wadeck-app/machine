import React from 'react';
import { Badge, Text, HorizontalStack, VerticalStack } from '@wadeck-app/dsl-ui';
import { PatternText } from './PatternText.js';

// The Command cell of the unified table of the Requests page: ONE small component, so that what is shown of a command (today plain monospace text) changes in one place.
// A command is untrusted text (a notice comes from another machine, a caller wrote it): a text node only, never interpreted.

export interface CommandCellProps {
  /** The command, or the name of a set of commands. */
  text: string;
  /** The command alias expansion (what runs); shown muted under the command. */
  expanded?: string;
  /** Why there is no expansion although the command uses an alias (not defined in the policy in force, no policy known): a muted note, never shown as an expansion. */
  expansionNote?: string;
  /** A set of commands: how many are left to decide (`total`: how many it holds when some are already allowed), the tool that asked, and how many of them accept a payload on stdin. */
  set?: { count: number; total?: number; tool?: string; stdinCount: number; /** Replaces the count text ("3 messages"): what is counted is not commands. */ words?: string };
  /** What goes under the command: the badges, the notes, the choice of what the Allow signs. */
  children?: React.ReactNode;
}

export function CommandCell({ text, expanded, expansionNote, set, children }: CommandCellProps) {
  return (
    <VerticalStack gap="gap-1" breakWords data-testid="command-cell">
      {set === undefined ? (
        // anywhere: a word with no space (an env assignment, a path) must not set the width of the column (#316).
        <Text tone="inherit" wrap="fit" data={{ testid: 'command-text' }} text="">
          <PatternText text={text} />
        </Text>
      ) : (
        <HorizontalStack wrap align="items-baseline" gap="gap-0" gapX="gap-2">
          <Text weight="semibold" wrap="words" data={{ testid: 'command-text' }} text={text} />
          {/* Two texts, not one: a narrow cell wraps between the number and the tool, never inside the tool (check:layout at 1024 px). The space between keeps the text whole for a reader and a test. */}
          <Text size="xs" tone="muted" text={set.words ?? `${set.total !== undefined && set.total !== set.count ? `${set.count} of ${set.total} left` : `${set.count} ${set.count === 1 ? 'command' : 'commands'}`}${set.tool !== undefined ? ',' : ''}`} />
          {set.tool !== undefined && (
            <>
              {' '}
              <Text size="xs" tone="muted" text={set.tool} />
            </>
          )}
          {/* Part of what the Allow signs: visible with the row closed. */}
          {set.stdinCount > 0 && <Badge label={`${set.stdinCount} accept${set.stdinCount === 1 ? 's' : ''} stdin`} variant="warning" tone="subtle" />}
        </HorizontalStack>
      )}
      {expanded !== undefined && expanded !== '' ? <Text mono size="xs" tone="muted" wrap="fit" data={{ testid: 'command-expanded' }} text={`= ${expanded}`} /> : null}
      {(expanded === undefined || expanded === '') && expansionNote !== undefined && expansionNote !== '' ? <Text size="xs" tone="muted" wrap="fit" data={{ testid: 'command-expansion-note' }} text={expansionNote} /> : null}
      {children}
    </VerticalStack>
  );
}
