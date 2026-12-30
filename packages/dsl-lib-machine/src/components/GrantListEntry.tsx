import React from 'react';
import { Text, VerticalStack } from '@wadeck-app/dsl-ui';
import type { GrantEntry } from '../lib/grantBlock.js';
import { StdinBadge } from './StdinBadge.js';

export function GrantListEntry({ e, i, total, shell }: { e: GrantEntry; i: number; total: number; shell: boolean }) {
  return (
    <VerticalStack gap="gap-0.5" role="group" ariaLabel={`Entry ${i + 1} of ${total}`} data-testid="grant-entry">
      <Text mono size="sm" wrap="anywhere" text={e.text} />
      {shell && <Text size="xs" tone="muted" text={`Shell: ${e.shell}`} />}
      {e.expanded !== undefined && <Text size="xs" tone="muted" wrap="anywhere" text={`Runs: ${e.expanded}`} />}
      {e.actorLine !== undefined && <Text size="xs" wrap="anywhere" text={e.actorLine} />}
      {e.stdin !== undefined && <StdinBadge decl={e.stdin} />}
    </VerticalStack>
  );
}
