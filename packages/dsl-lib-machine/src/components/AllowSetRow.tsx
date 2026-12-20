import React from 'react';
import { Card, Checkbox, HorizontalStack, Tooltip, VerticalStack } from '@wadeck-app/dsl-ui';
import { LabelledStack } from './forks/LabelledStack.js';

// ONE row of the list of a set, for a command entry and for a proposed command alias alike (D-alias-as-entry-row): the same card, the same checkbox position, the same text column
// and badge column, the same secondary lines. Nothing here is a right: the card signs the ticked rows in one policy when the owner presses Allow.

export interface AllowSetRowSelect {
  label: string;
  checked: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
  /** Why the box cannot be changed (a locked alias): shown as a tooltip on the box. */
  lockedBecause?: string;
}

export interface AllowSetRowProps {
  /** `Entry 3`, `Alias <@flow>`: the accessible name of the row. */
  ariaLabel: string;
  testId: string;
  status: string;
  /** Absent: nothing can be signed here (no admin key), no box. */
  select?: AllowSetRowSelect;
  /** What comes before the text: the number and the shell of an entry, the `Alias` badge of a definition. */
  lead: React.ReactNode;
  /** The text of the row (a text node, in monospace, wrapped at any character: a caller wrote it). */
  text: React.ReactNode;
  badges: React.ReactNode;
  /** Secondary lines under the first one. */
  lines?: React.ReactNode;
}

export function AllowSetRow({ ariaLabel, testId, status, select, lead, text, badges, lines }: AllowSetRowProps) {
  const box =
    select === undefined ? null : (
      // The icon Checkbox is a 20 px box with no text baseline: the row (items-center) centres it on the line of the text next to it.
      <Checkbox aria-label={select.label} checked={select.checked} disabled={select.disabled} onChange={(ev) => select.onChange(ev.target.checked)} />
    );
  return (
    <VerticalStack as="li" gap="gap-0" ariaLabel={ariaLabel} data-testid={testId} data-status={status}>
      <Card padding="sm">
        <VerticalStack gap="gap-1">
          <HorizontalStack wrap align="items-center" gapX="gap-2" gapY="gap-1">
            {box !== null && (select?.lockedBecause !== undefined ? <Tooltip content={select.lockedBecause} maxWidth="sm">{box}</Tooltip> : box)}
            {lead}
            <LabelledStack direction="block" growBasis>
              {text}
            </LabelledStack>
            <HorizontalStack wrap align="items-center" gap="gap-1.5">
              {badges}
            </HorizontalStack>
          </HorizontalStack>
          {lines}
        </VerticalStack>
      </Card>
    </VerticalStack>
  );
}
