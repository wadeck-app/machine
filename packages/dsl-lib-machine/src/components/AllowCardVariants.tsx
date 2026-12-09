import React from 'react';
import { Badge, type BadgeVariant, HorizontalStack, Text, Tooltip } from '@wadeck-app/dsl-ui';
import { PatternText } from './forks/PatternText.js';
import { elapsedText, signedHeadline, type ProgressRecord, type ProgressSummary, type StepState } from '../lib/allowProgress.js';
import { MachineName } from './MachineName.js';
import { StepMarker } from './StepMarker.js';

// The header of the card of a request after Allow (layout C, chosen 2026-12-06 after an A/B test). The command is primary (14px mono, truncated with a
// tooltip, never wrapping the layout); the machine and the lifetime are muted 12px; the status is ONE badge that leads line 1 and replaces the icon, then the
// command, the duration and the buttons at the end; line 2 is the machine and the lifetime. Standard dsl-ui atoms and layout utilities only, theme tokens only.

const ICON_STATE: Record<'active' | 'success' | 'danger', StepState> = { active: 'active', success: 'done', danger: 'failed' };
const OUTCOME_VARIANT: Record<'active' | 'success' | 'danger', BadgeVariant> = { active: 'primary', success: 'success', danger: 'danger' };

// A success is slim: what is only useful while it runs (the duration, the buttons) shows on hover, on keyboard focus anywhere in the card, or when Details is
// open. They stay in the DOM and in the tab order. The card carries the `group` class.
const REVEAL = 'opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100';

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

function Command({ command, summary, marker }: { command: string; summary: ProgressSummary; marker: boolean }) {
  return (
    <HorizontalStack gap="gap-2" align="items-center">
      {marker && (
        <span className="shrink-0">
          <StepMarker state={ICON_STATE[summary.tone]} />
        </span>
      )}
      <Tooltip content={command} maxWidth="md" describe={false} className="min-w-0">
        <span className="min-w-0 truncate">
          <PatternText size="sm" text={command} />
        </span>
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
          <Text tone="muted" size="xs" text="·" />
          <Tooltip content={signed.full} maxWidth="md" className="min-w-0">
            <span className="min-w-0 truncate">
              <Text tone="muted" size="xs" text={`Signed: ${signedHeadline(signed.short)}`} />
            </span>
          </Tooltip>
        </>
      )}
    </HorizontalStack>
  );
}

function Duration({ record, now, slim }: { record: ProgressRecord; now: number; slim: boolean }) {
  return (
    <span className={`shrink-0 ${slim ? REVEAL : ''}`}>
      <Text tone="muted" size="xs" text={elapsedText(record, now)} />
    </span>
  );
}

/** The ONE status of the request (badge, announced to a screen reader). */
function StatusBadge({ summary }: { summary: ProgressSummary }) {
  return (
    <span data-testid="allow-status" aria-live="polite" className="shrink-0">
      <HorizontalStack gap="gap-2" align="items-center">
        <Badge label={summary.text} variant={OUTCOME_VARIANT[summary.tone]} tone="subtle" />
      </HorizontalStack>
    </span>
  );
}

function Buttons({ actions, slim }: { actions: React.ReactNode; slim: boolean }) {
  return <span className={`shrink-0 ${slim ? REVEAL : ''}`}>{actions}</span>;
}

/** The status badge leads line 1 and replaces the icon; the duration and the buttons close it; line 2 is the machine and the lifetime. */
export function AllowCardHeader({ command, record, summary, now, slim, actions }: AllowCardHeaderParts) {
  return (
    <>
      <HorizontalStack gap="gap-3" align="items-center" justify="justify-between">
        <div className="min-w-0 flex-1">
          <HorizontalStack gap="gap-2" align="items-center">
            <StatusBadge summary={summary} />
            <div className="min-w-0">
              <Command command={command} summary={summary} marker={false} />
            </div>
          </HorizontalStack>
        </div>
        <div className="shrink-0">
          <HorizontalStack gap="gap-2" align="items-center">
            <Duration record={record} now={now} slim={slim} />
            <Buttons actions={actions} slim={slim} />
          </HorizontalStack>
        </div>
      </HorizontalStack>
      <div>
        <MetaLine record={record} />
      </div>
    </>
  );
}
