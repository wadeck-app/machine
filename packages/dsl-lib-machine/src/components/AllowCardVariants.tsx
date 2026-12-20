import React from 'react';
import { Badge, type BadgeVariant, HorizontalStack, Text, Tooltip, VerticalStack } from '@wadeck-app/dsl-ui';
import { LabelledStack } from './forks/LabelledStack.js';
import { PatternText } from './PatternText.js';
import { elapsedText, signedHeadline, type ProgressRecord, type ProgressSummary } from '../lib/allowProgress.js';
import { MachineName } from './MachineName.js';

// The header of the card of a request after Allow (layout C, chosen 2026-12-06 after an A/B test). The command is primary (14px mono, truncated with a
// tooltip, never wrapping the layout); the machine and the lifetime are muted 12px; the status is ONE badge that leads line 1 and replaces the icon, then the
// command, the duration and the buttons at the end; line 2 is the machine and the lifetime. Standard dsl-ui atoms and layout utilities only, theme tokens only.

const OUTCOME_VARIANT: Record<ProgressSummary['tone'], BadgeVariant> = { active: 'primary', success: 'success', warning: 'warning', danger: 'danger' };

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

function Command({ command }: { command: string }) {
  return (
    <HorizontalStack gap="gap-2" align="items-center">
      <Tooltip content={command} maxWidth="md" describe={false} shrinkable>
        <PatternText size="sm" text={command} truncate />
      </Tooltip>
    </HorizontalStack>
  );
}

/** Machine and lifetime: one muted 12px line, the full signing sentence in the tooltip of the lifetime. */
function MetaLine({ record }: { record: ProgressRecord }) {
  const signed = record.signedSummary;
  return (
    <HorizontalStack gap="gap-1" align="items-center">
      <Text tone="muted" size="xs" text="on" />
      <MachineName name={record.machineName} muted size="xs" />
      {signed !== undefined && (
        <>
          {/* The sentence is ALWAYS reachable (the Text tooltip shows only when the run is cut): the Tooltip owns it. */}
          <Tooltip content={signed.full} maxWidth="md" shrinkable>
            <Text tone="muted" size="xs" truncate tooltip={false} text={`Signed: ${signedHeadline(signed.short)}`} />
          </Tooltip>
        </>
      )}
    </HorizontalStack>
  );
}

/** The ONE status of the request (badge, announced to a screen reader). Never shrinks: its parent row gives it `auto`. */
function StatusBadge({ summary }: { summary: ProgressSummary }) {
  return (
    <LabelledStack direction="block" live testId="allow-status">
      <HorizontalStack gap="gap-2" align="items-center">
        <Badge label={summary.text} variant={OUTCOME_VARIANT[summary.tone]} tone="subtle" />
      </HorizontalStack>
    </LabelledStack>
  );
}

/** The status badge leads line 1 and replaces the icon; the duration and the buttons close it; line 2 is the machine and the lifetime. */
export function AllowCardHeader({ command, record, summary, now, slim, actions }: AllowCardHeaderParts) {
  return (
    <>
      <HorizontalStack gap="gap-3" align="items-center" justify="justify-between" itemSizes={['flex', 'auto']}>
        <HorizontalStack gap="gap-2" align="items-center" itemSizes={['auto', 'shrink']}>
          <StatusBadge summary={summary} />
          <Command command={command} />
        </HorizontalStack>
        {/* A succeeded card is slim: the duration and the buttons are drawn when the card (a `group`) is hovered or holds the focus. They stay in the DOM and the tab order. */}
        <HorizontalStack gap="gap-2" align="items-center" reveal={slim} itemSizes={['auto', 'auto']}>
          <Text tone="muted" size="xs" text={elapsedText(record, now)} />
          {actions}
        </HorizontalStack>
      </HorizontalStack>
      <VerticalStack gap="gap-0">
        <MetaLine record={record} />
      </VerticalStack>
    </>
  );
}
