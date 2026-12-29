import React from 'react';
import { Collapsible, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { grantSections, WIDENING_LINE, type GrantEntry } from '../lib/grantBlock.js';
import { StdinBadge } from './StdinBadge.js';

// What an Allow signs, entry by entry (MACH-211, T4): the machine, then for each entry its exact text, what a typed template also matches and the stdin rule. The same block in the
// dialog of a batch or a set and in the card of a single request. The lifetime and the passphrase come after it, in the dialog.
// MACH-255: what is the same for every entry is said ONCE (the shell as a header, the "also matches" legend), and a long set folds its recognised read-only commands.

export interface GrantListProps {
  machine: string;
  entries: readonly GrantEntry[];
}

function Entry({ e, i, total, shell }: { e: GrantEntry; i: number; total: number; shell: boolean }) {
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

export function GrantList({ machine, entries }: GrantListProps) {
  const { listed, folded, shell } = grantSections(entries);
  const position = (e: GrantEntry) => entries.indexOf(e);
  const show = (e: GrantEntry) => <Entry key={JSON.stringify([e.shell, e.text, e.stdin ?? null, e.actorLine ?? null])} e={e} i={position(e)} total={entries.length} shell={shell === undefined} />;
  return (
    <VerticalStack gap="gap-1" data-testid="grant-list">
      <Text size="xs" tone="muted" text={`On ${machine}:`} />
      {shell !== undefined && <Text size="xs" tone="muted" text={`Shell: ${shell}`} />}
      {entries.some((e) => e.widened) && <Text size="xs" data={{ testid: 'widening-legend' }} text={WIDENING_LINE} />}
      {listed.map(show)}
      {folded.length > 0 && <Collapsible title={`Show ${folded.length} read-only commands`}>{<VerticalStack gap="gap-1">{folded.map(show)}</VerticalStack>}</Collapsible>}
    </VerticalStack>
  );
}
