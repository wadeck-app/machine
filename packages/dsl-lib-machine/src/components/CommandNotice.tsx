import React from 'react';
import { Collapsible, Notice, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { foldRefusal, splitCommandText } from '../lib/commandText.js';

// The texts of the module (and of the daemon) write a command between backticks. They are shown with the Text atom in monospace, never with their backticks (UX review).
// A Notice takes plain text only: the prose stays in its box and the sentences that hold a command follow it (lib/commandText.ts).
// An error (danger or warning) is never cut: its cause is in the box, its fix (the sentences with a command) under it, and the rest is folded in Details, not clamped behind "...".

export interface CommandNoticeProps {
  /** The message; a command is between backticks. */
  label: string;
  variant?: 'default' | 'success' | 'warning' | 'danger' | 'info';
}

/** A Notice whose commands are monospace: the sentences with a command are shown under the box, the box keeps the rest. No box when there is no prose. */
export function CommandNotice({ label, variant = 'info' }: CommandNoticeProps) {
  const folded = variant === 'danger' || variant === 'warning' ? foldRefusal(label) : undefined;
  if (folded !== undefined) {
    return (
      <VerticalStack gap="gap-1">
        <Notice variant={variant} label={folded.cause} maxLines={6} />
        {folded.fix.map((sentence, i) => (
          <Text key={i} inlineCode size="sm" block wrap="words" text={sentence} />
        ))}
        <Collapsible title="Details">
          <VerticalStack gap="gap-1">
            {folded.rest.map((line, i) => (
              <Text key={i} block tone="inherit" wrap="words" text="">
                <Text mono size="xs" text={line} />
              </Text>
            ))}
          </VerticalStack>
        </Collapsible>
      </VerticalStack>
    );
  }
  const { prose, withCommands } = splitCommandText(label);
  if (withCommands.length === 0) {
    return <Notice label={label} variant={variant} maxLines={6} />;
  }
  return (
    <VerticalStack gap="gap-1">
      {prose !== '' && <Notice label={prose} variant={variant} maxLines={6} />}
      {withCommands.map((sentence, i) => (
        <Text key={i} inlineCode size="sm" block wrap="words" text={sentence} />
      ))}
    </VerticalStack>
  );
}
