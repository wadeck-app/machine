import React from 'react';
import { HorizontalStack, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { elapsedText, type ProgressRecord, type ProgressSummary } from '../lib/allowProgress.js';
import { AllowCardCommand } from './AllowCardCommand.js';
import { AllowCardMetaLine } from './AllowCardMetaLine.js';
import { AllowCardStatusBadge } from './AllowCardStatusBadge.js';

// The header of the card of a request after Allow (layout C, chosen 2026-12-06 after an A/B test). The command is primary (14px mono, truncated with a
// tooltip, never wrapping the layout); the machine and the lifetime are muted 12px; the status is ONE badge that leads line 1 and replaces the icon, then the
// command, the duration and the buttons at the end; line 2 is the machine and the lifetime. Standard dsl-ui atoms and layout utilities only, theme tokens only.

// A success is slim: what is only useful while it runs (the duration, the buttons) shows on hover, on keyboard focus anywhere in the card, or when Details is
// open (`reveal` of HorizontalStack). They stay in the DOM and in the tab order. The card carries the `group` class.

export interface AllowCardHeaderParts {
  command: string;
  record: ProgressRecord;
  summary: ProgressSummary;
  now: number;
  /** A succeeded card with Details closed: the duration and the buttons are drawn on hover or focus only. */
  slim: boolean;
  /** Allow again, the details chevron and the dismiss cross, already built by the card. */
  actions: React.ReactNode;
}

/** The status badge leads line 1 and replaces the icon; the duration and the buttons close it; line 2 is the machine and the lifetime. */
export function AllowCardHeader({ command, record, summary, now, slim, actions }: AllowCardHeaderParts) {
  return (
    <>
      <HorizontalStack gap="gap-3" align="items-center" justify="justify-between" itemSizes={['flex', 'auto']}>
        <HorizontalStack gap="gap-2" align="items-center" itemSizes={['auto', 'shrink']}>
          <AllowCardStatusBadge summary={summary} />
          <AllowCardCommand command={command} />
        </HorizontalStack>
        {/* A succeeded card is slim: the duration and the buttons are drawn when the card (a `group`) is hovered or holds the focus. They stay in the DOM and the tab order. */}
        <HorizontalStack gap="gap-2" align="items-center" reveal={slim} itemSizes={['auto', 'auto']}>
          <Text tone="muted" size="xs" text={elapsedText(record, now)} />
          {actions}
        </HorizontalStack>
      </HorizontalStack>
      <VerticalStack gap="gap-0">
        <AllowCardMetaLine record={record} />
      </VerticalStack>
    </>
  );
}
