import React from 'react';
import { Badge, type BadgeVariant, HorizontalStack, Text } from '@wadeck-app/dsl-ui';
import { elapsedText, signedHeadline, type ProgressRecord, type ProgressSummary, type StepState } from '../lib/allowProgress.js';
import { MachineName } from './MachineName.js';
import { StepMarker } from './StepMarker.js';

// The header of the card of a request after Allow (A/B test "allowcard", dev dock of the host). User feedback 2026-12-06: the command, the status and the
// signed text were on one line, same size, same typeface; and a succeeded card kept a green bar, four green chips, the duration and the buttons. The
// hierarchy is the same in the three layouts: the command is primary (14px mono, truncated with a tooltip, never wrapping the layout); the machine and the
// lifetime are muted 12px; the status is ONE badge next to the duration. The layouts differ in WHERE the status sits. Standard dsl-ui atoms and layout
// utilities only, theme tokens only.

export type AllowCardVariant = 'A' | 'B' | 'C';

export const ALLOW_CARD_OPTIONS = {
  A: { label: 'A: status right', hint: 'Line 1: status icon, command, then the status badge and the duration and the buttons at the end. Line 2: machine and lifetime, muted.' },
  B: { label: 'B: status under', hint: 'Line 1: status icon, command and the buttons only. Line 2: machine and lifetime on the left, status badge and duration on the right.' },
  C: { label: 'C: status leads', hint: 'Line 1: the status badge first (it replaces the icon), then the command, the duration and the buttons at the end. Line 2: machine and lifetime, muted.' },
} as const;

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
      <span title={command} className="min-w-0 truncate">
        <Text mono size="sm" text={command} />
      </span>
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
          <span title={signed.full} className="min-w-0 truncate">
            <Text tone="muted" size="xs" text={`Signed: ${signedHeadline(signed.short)}`} />
          </span>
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

/** The ONE status of the request (badge, announced to a screen reader), with the duration next to it unless `withDuration` is false. */
function StatusBadge({ record, summary, now, slim, withDuration }: { record: ProgressRecord; summary: ProgressSummary; now: number; slim: boolean; withDuration: boolean }) {
  return (
    <span data-testid="allow-status" aria-live="polite" className="shrink-0">
      <HorizontalStack gap="gap-2" align="items-center">
        <Badge label={summary.text} variant={OUTCOME_VARIANT[summary.tone]} tone="subtle" />
        {withDuration && <Duration record={record} now={now} slim={slim} />}
      </HorizontalStack>
    </span>
  );
}

function Buttons({ actions, slim }: { actions: React.ReactNode; slim: boolean }) {
  return <span className={`shrink-0 ${slim ? REVEAL : ''}`}>{actions}</span>;
}

function Row({ left, right }: { left: React.ReactNode; right: React.ReactNode }) {
  return (
    <HorizontalStack gap="gap-3" align="items-center" justify="justify-between">
      <div className="min-w-0 flex-1">{left}</div>
      <div className="shrink-0">{right}</div>
    </HorizontalStack>
  );
}

// Under the command, not under the icon (14 px icon + 8 px gap).
const Indented = ({ children }: { children: React.ReactNode }) => <div className="pl-[22px]">{children}</div>;
// Under the command when the badge leads: no fixed width to align with, a small indent only.
const Plain = ({ children }: { children: React.ReactNode }) => <div>{children}</div>;

/** Layout A: the status sits at the right of the command line, before the buttons. */
export function HeaderA({ command, record, summary, now, slim, actions }: AllowCardHeaderParts) {
  return (
    <>
      <Row
        left={<Command command={command} summary={summary} marker />}
        right={
          <HorizontalStack gap="gap-2" align="items-center">
            <StatusBadge record={record} summary={summary} now={now} slim={slim} withDuration />
            <Buttons actions={actions} slim={slim} />
          </HorizontalStack>
        }
      />
      <Indented>
        <MetaLine record={record} />
      </Indented>
    </>
  );
}

/** Layout B: line 1 is the command and the buttons; the status shares line 2 with the machine and the lifetime. */
export function HeaderB({ command, record, summary, now, slim, actions }: AllowCardHeaderParts) {
  return (
    <>
      <Row left={<Command command={command} summary={summary} marker />} right={<Buttons actions={actions} slim={slim} />} />
      <Indented>
        <Row left={<MetaLine record={record} />} right={<StatusBadge record={record} summary={summary} now={now} slim={slim} withDuration />} />
      </Indented>
    </>
  );
}

/** Layout C: the status badge leads line 1 and replaces the icon; the duration and the buttons close it; line 2 is the machine and the lifetime. */
export function HeaderC({ command, record, summary, now, slim, actions }: AllowCardHeaderParts) {
  return (
    <>
      <Row
        left={
          <HorizontalStack gap="gap-2" align="items-center">
            <StatusBadge record={record} summary={summary} now={now} slim={slim} withDuration={false} />
            <div className="min-w-0">
              <Command command={command} summary={summary} marker={false} />
            </div>
          </HorizontalStack>
        }
        right={
          <HorizontalStack gap="gap-2" align="items-center">
            <Duration record={record} now={now} slim={slim} />
            <Buttons actions={actions} slim={slim} />
          </HorizontalStack>
        }
      />
      <Plain>
        <MetaLine record={record} />
      </Plain>
    </>
  );
}

export const HEADER_OF = { A: HeaderA, B: HeaderB, C: HeaderC } as const;
