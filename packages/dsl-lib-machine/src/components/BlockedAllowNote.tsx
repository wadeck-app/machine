import React from 'react';
import { CodeBlock, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { blockedReason } from '../lib/blockedAllow.js';

// Under a row whose Allow cannot work on this page (MACH-212, T5): why, in plain words and visible (a disabled button with only a tooltip leaves the owner guessing), and the exact command to run
// instead, in a block that copies in one click. Nothing is clickable here except Copy.

export interface BlockedAllowNoteProps {
  /** The machine the request is for. */
  machine: string;
  nextCommand: string;
  nextWhere: string;
}

export function BlockedAllowNote({ machine, nextCommand, nextWhere }: BlockedAllowNoteProps) {
  return (
    <VerticalStack gap="gap-1" data-testid="blocked-allow">
      <Text size="xs" text={blockedReason({ machine, nextCommand, nextWhere })} />
      <CodeBlock text={nextCommand} wrap copyPlacement="end" ariaLabel={`Command to run on ${machine}`} />
    </VerticalStack>
  );
}
