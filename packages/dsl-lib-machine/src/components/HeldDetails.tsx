import React from 'react';
import { Text } from '@wadeck-app/dsl-ui';
import { CallerAskNote } from './CallerAskNote.js';
import type { HeldRequestRow } from './HeldRequests.js';
import { LabelledStack } from './forks/LabelledStack.js';

// The Details panel of a held card: every fact and every long sentence the card leaves out of its one status line.

export interface HeldDetailsProps {
  row: HeldRequestRow;
  /** The machine Allow signs for; absent when Allow is not offered. */
  machine: { name: string } | undefined;
  /** The chosen lifetime in words (`lifetimeWords`). */
  words: string;
}

export function HeldDetails({ row, machine, words }: HeldDetailsProps) {
  return (
    <LabelledStack gap="1" textXs muted testId="held-details">
      {row.renewal !== undefined && (
        <LabelledStack direction="block" testId="renewal-note">
          Renewal: {row.renewal.note}. Allowing it replaces {row.shell} {JSON.stringify(row.renewal.entry)} (its counter starts again), it does not add a command.
        </LabelledStack>
      )}
      {row.commandTruncated === true && <LabelledStack direction="block">Truncated: only the first part of the command was reported.</LabelledStack>}
      {row.ask !== undefined && <CallerAskNote ask={row.ask} where="card" warning={false} />}
      {row.note !== undefined && <LabelledStack direction="block" testId="notice-note">{row.note}</LabelledStack>}
      {machine !== undefined && (
        <LabelledStack direction="block" testId="held-widening">
          {row.renewal === undefined ? (
            <Text size="xs" tone="muted" text="Widens rights: every trusted peer may run this on ">
              <Text mono size="xs" text={machine.name} />
              <Text size="xs" tone="muted" text={`, byte for byte, ${words}.`} />
            </Text>
          ) : (
            <Text size="xs" tone="muted" text={`Renews ${row.shell} ${JSON.stringify(row.renewal.entry)} on `}>
              <Text mono size="xs" text={machine.name} />
              <Text size="xs" tone="muted" text={` (the used up or expired entry is replaced, its counter starts again), ${words}.`} />
            </Text>
          )}
        </LabelledStack>
      )}
      <LabelledStack direction="block">
        Once: the command runs once, then the next identical request is refused (or held) again. A permanent lifetime, 50 calls or more, or more than 7 days is flagged: with the admin key unlocked it is signed only after a second click.
      </LabelledStack>
    </LabelledStack>
  );
}
