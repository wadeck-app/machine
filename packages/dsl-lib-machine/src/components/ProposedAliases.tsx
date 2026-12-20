import React from 'react';
import { Badge, Card, HorizontalStack, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import type { ProposedAlias } from '../lib/allowSetFlow.js';

// The command alias definitions a set PROPOSES (#388, command-aliases.md section 7), each in FULL with the entries that use it. A proposal grants nothing: it is the caller's text, shown as a
// text node only; ticking an entry that uses it signs the definition in the SAME policy (one signature), and a definition that no ticked entry uses is never signed.

export interface ProposedAliasesProps {
  aliases: readonly ProposedAlias[];
  /** The entries ticked now (1-based). Absent: nothing is said about what will be signed (the owner has not chosen yet). */
  ticked?: ReadonlySet<number>;
}

const entriesText = (usedBy: readonly number[]): string => `${usedBy.length === 1 ? 'entry' : 'entries'} ${usedBy.join(', ')}`;

export function ProposedAliases({ aliases, ticked }: ProposedAliasesProps) {
  if (aliases.length === 0) return null;
  return (
    <VerticalStack gap="gap-1" ariaLabel="Command aliases proposed by the set" data-testid="proposed-aliases">
      <Text size="xs" tone="muted" text="This set proposes command aliases: nothing is defined until you sign, and signing an entry that uses one signs its definition in the same policy. Read each text in full." />
      {aliases.map((a) => {
        const signed = ticked === undefined ? undefined : a.usedBy.some((i) => ticked.has(i));
        return (
          <Card padding="sm" key={a.name}>
            <VerticalStack gap="gap-0.5" data-testid={`proposed-alias-${a.name}`}>
              <HorizontalStack wrap align="items-center" gapX="gap-2" gapY="gap-1">
                <Badge label="New alias" variant="warning" tone="subtle" />
                <Text mono size="sm" wrap="anywhere" text={`<@${a.name}> = ${a.text}`} />
              </HorizontalStack>
              <Text size="xs" tone="muted" text={`Used by ${entriesText(a.usedBy)}.${signed === undefined ? '' : signed ? ' Signed with the ticked entries.' : ' No ticked entry uses it: it is not signed.'}`} />
            </VerticalStack>
          </Card>
        );
      })}
    </VerticalStack>
  );
}
