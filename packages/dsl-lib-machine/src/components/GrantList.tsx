import React from 'react';
import { Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { WIDENING_LINE, type GrantEntry } from '../lib/grantBlock.js';
import { StdinBadge } from './StdinBadge.js';

// What an Allow signs, entry by entry (MACH-211, T4): the machine, then for each entry its shell, its exact text, what a typed template also matches and the stdin rule. The same block in the
// dialog of a batch or a set and in the card of a single request. The lifetime and the passphrase come after it, in the dialog.

export interface GrantListProps {
  machine: string;
  entries: readonly GrantEntry[];
}

export function GrantList({ machine, entries }: GrantListProps) {
  return (
    <VerticalStack gap="gap-1" data-testid="grant-list">
      <Text size="xs" tone="muted" text={`On ${machine}:`} />
      {entries.map((e, i) => (
        <VerticalStack key={JSON.stringify([e.shell, e.text, e.stdin ?? null])} gap="gap-0.5" role="group" ariaLabel={`Entry ${i + 1} of ${entries.length}`} data-testid="grant-entry">
          <Text mono size="sm" wrap="anywhere" text={e.text} />
          <Text size="xs" tone="muted" text={`Shell: ${e.shell}`} />
          {e.expanded !== undefined && <Text size="xs" tone="muted" wrap="anywhere" text={`Runs: ${e.expanded}`} />}
          {e.widened && <Text size="xs" text={WIDENING_LINE} />}
          {e.stdin !== undefined && <StdinBadge decl={e.stdin} />}
        </VerticalStack>
      ))}
    </VerticalStack>
  );
}
