import React from 'react';
import { Badge, type BadgeVariant, HorizontalStack, Text } from '@wadeck-app/dsl-ui';
import { LabelledStack } from './forks/LabelledStack.js';
import { PatternText } from './forks/PatternText.js';
import { ShrinkableTooltip } from './forks/ShrinkableTooltip.js';
import { TextRun } from './forks/TextRun.js';
import { elapsedText, signedHeadline, type ProgressRecord, type ProgressSummary } from '../lib/allowProgress.js';
import { MachineName } from './MachineName.js';

// The header of the card of a request after Allow (layout C, chosen 2026-12-06 after an A/B test). The command is primary (14px mono, truncated with a
// tooltip, never wrapping the layout); the machine and the lifetime are muted 12px; the status is ONE badge that leads line 1 and replaces the icon, then the
// command, the duration and the buttons at the end; line 2 is the machine and the lifetime. Standard dsl-ui atoms and layout utilities only, theme tokens only.

const OUTCOME_VARIANT: Record<ProgressSummary['tone'], BadgeVariant> = { active: 'primary', success: 'success', warning: 'warning', danger: 'danger' };

// A success is slim: what is only useful while it runs (the duration, the buttons) shows on hover, on keyboard focus anywhere in the card, or when Details is
// open (`reveal` of LabelledStack). They stay in the DOM and in the tab order. The card carries the `group` class.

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
      <ShrinkableTooltip content={command} maxWidth="md" describe={false}>
        <TextRun wrap="truncate">
          <PatternText size="sm" text={command} />
        </TextRun>
      </ShrinkableTooltip>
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
          <Text tone="muted" size="xs" text="·" />
          <ShrinkableTooltip content={signed.full} maxWidth="md">
            <TextRun wrap="truncate">
              <Text tone="muted" size="xs" text={`Signed: ${signedHeadline(signed.short)}`} />
            </TextRun>
          </ShrinkableTooltip>
        </>
      )}
    </HorizontalStack>
  );
}

function Duration({ record, now, slim }: { record: ProgressRecord; now: number; slim: boolean }) {
  return (
    <LabelledStack direction="block" noShrink reveal={slim}>
      <Text tone="muted" size="xs" text={elapsedText(record, now)} />
    </LabelledStack>
  );
}

/** The ONE status of the request (badge, announced to a screen reader). */
function StatusBadge({ summary }: { summary: ProgressSummary }) {
  return (
    <LabelledStack direction="block" noShrink live testId="allow-status">
      <HorizontalStack gap="gap-2" align="items-center">
        <Badge label={summary.text} variant={OUTCOME_VARIANT[summary.tone]} tone="subtle" />
      </HorizontalStack>
    </LabelledStack>
  );
}

function Buttons({ actions, slim }: { actions: React.ReactNode; slim: boolean }) {
  return (
    <LabelledStack direction="block" noShrink reveal={slim}>
      {actions}
    </LabelledStack>
  );
}

/** The status badge leads line 1 and replaces the icon; the duration and the buttons close it; line 2 is the machine and the lifetime. */
export function AllowCardHeader({ command, record, summary, now, slim, actions }: AllowCardHeaderParts) {
  return (
    <>
      <HorizontalStack gap="gap-3" align="items-center" justify="justify-between">
        <LabelledStack direction="block" grow>
          <HorizontalStack gap="gap-2" align="items-center">
            <StatusBadge summary={summary} />
            <LabelledStack direction="block" shrinkable>
              <Command command={command} />
            </LabelledStack>
          </HorizontalStack>
        </LabelledStack>
        <LabelledStack direction="block" noShrink>
          <HorizontalStack gap="gap-2" align="items-center">
            <Duration record={record} now={now} slim={slim} />
            <Buttons actions={actions} slim={slim} />
          </HorizontalStack>
        </LabelledStack>
      </HorizontalStack>
      <LabelledStack direction="block">
        <MetaLine record={record} />
      </LabelledStack>
    </>
  );
}
