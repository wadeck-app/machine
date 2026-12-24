import React from 'react';
import { CodeBlock, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { blockedReason, localSetCommands } from '../lib/blockedAllow.js';

// Under a row whose Allow cannot work on this page (MACH-212, T5): why, in plain words and visible (a disabled button with only a tooltip leaves the owner guessing), and the exact command to run
// instead, in a block that copies in one click. Nothing is clickable here except Copy.

export interface BlockedAllowNoteProps {
  /** The machine the request is for. */
  machine: string;
  nextCommand: string;
  nextWhere: string;
}

/** The same for a SET of a machine that manages its own allow list: one sentence, then the two commands that decide it there (approve everything, refuse). */
export function BlockedSetNote({ machine, setId }: { machine: string; setId: string }) {
  const cmd = localSetCommands(setId);
  return (
    <VerticalStack gap="gap-1.5" data-testid="blocked-allow">
      <Text size="xs" text={`${machine} manages its own allow list: approve this set on that machine.`} />
      <Text size="xs" tone="muted" text="Approve every entry (it asks the passphrase of that machine):" />
      <CodeBlock text={cmd.approve} wrap copyPlacement="end" copyLabel="Copy approve command" ariaLabel={`Approve all entries on ${machine}`} />
      <Text size="xs" tone="muted" text="Or refuse the set:" />
      <CodeBlock text={cmd.refuse} wrap copyPlacement="end" copyLabel="Copy refuse command" ariaLabel={`Refuse the set on ${machine}`} />
    </VerticalStack>
  );
}

export function BlockedAllowNote({ machine, nextCommand, nextWhere }: BlockedAllowNoteProps) {
  return (
    <VerticalStack gap="gap-1" data-testid="blocked-allow">
      <Text size="xs" text={blockedReason({ machine, nextCommand, nextWhere })} />
      <CodeBlock text={nextCommand} wrap copyPlacement="end" ariaLabel={`Command to run on ${machine}`} />
    </VerticalStack>
  );
}
