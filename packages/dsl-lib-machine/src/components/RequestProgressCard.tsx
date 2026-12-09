import React, { useEffect, useId, useState } from 'react';
import { ButtonAction, Card, Collapsible, HorizontalStack, IconButton, Notice, VerticalStack } from '@wadeck-app/dsl-ui';
import { summaryOf, type ProgressRecord } from '../lib/allowProgress.js';
import type { AllowApi } from '../lib/allowFlow.js';
import { AllowCardHeader } from './AllowCardVariants.js';
import { AllowProgress } from './AllowProgress.js';
import { AuditNoteLine } from './AuditNoteLine.js';
import { AllowProgressDetails } from './AllowProgressDetails.js';
import { OfflineRetryPanel } from './OfflineRetryPanel.js';
import { LabelledStack } from './forks/LabelledStack.js';
import { Glyph } from './forks/Glyph.js';

/** After a success, the notes under the header (a delivery warning, the audit note) stay open this long after the end, then collapse. */
export const COLLAPSE_AFTER_MS = 10_000;

export interface RequestProgressCardProps {
  /** The request the progress belongs to: its command names the card for a screen reader. */
  row: { id: string; command: string };
  record: ProgressRecord;
  /** Epoch milliseconds, ticking in the owner while a progress is not finished. */
  now: number;
  /** Allow is offered for this request: a failed signature or delivery offers Allow again. */
  canRetry: boolean;
  /** Names the card for a screen reader; default: the held request of the command. */
  label?: string;
  /** One line the owner wants next to the progress (the notice recipients were not sent ...). */
  warning?: string;
  /** A neutral line that needs no action (the expired entries an Allow removed from the policy): shown as information, never as a warning. */
  info?: string;
  /** The detail of the info line, behind a closed disclosure (the removed entries): its title and one text per line. */
  infoMore?: { title: string; lines: readonly string[] };
  /** The page API: with it, a policy signed for an OFFLINE machine offers Retry delivery (#279). Absent: no button. */
  api?: AllowApi;
  /** The retained policy reached the offline machine (Retry delivery): the owner updates the record (`redelivered`). */
  onDelivered?: () => void;
  onRetry: () => void;
  onDismiss: () => void;
}

/**
 * A request that is only a progress display (after Allow). Header: the command as the primary element, a muted line (machine, lifetime), ONE status badge
 * next to the duration (AllowCardVariants.tsx). While it runs, or after a failure: the thin stepper (bar and chips) and the one-line cause;
 * a failure stays open until it is dismissed and offers Allow again when nothing was installed. A success is slim AT ONCE: no bar, no chips, and the
 * duration and the buttons only on hover or focus (or with Details open); the vertical steps and the long explanation are behind Details.
 */
export function RequestProgressCard({ row, record, now, canRetry, label, warning, info, infoMore, api, onDelivered, onRetry, onDismiss }: RequestProgressCardProps) {
  const summary = summaryOf(record, now);
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  // Retry delivery delivered the retained policy: the list stays (it says who took it) although the record is a direct delivery now.
  const [redelivered, setRedelivered] = useState(false);
  const finishedAt = record.finishedAt;

  useEffect(() => {
    if (!summary.succeeded || finishedAt === undefined) {
      setCollapsed(false);
      return undefined;
    }
    const left = Math.max(0, COLLAPSE_AFTER_MS - (Date.now() - finishedAt));
    const timer = setTimeout(() => setCollapsed(true), left);
    return () => clearTimeout(timer);
  }, [summary.succeeded, finishedAt]);

  // An OFFLINE target: the panel (api given) says the fact and the fix ONCE, so the generic delivery line and the explanation of the details are not repeated; the steps
  // (three of them "not needed") are never drawn for it, neither as the bar nor in the details.
  const offlineTarget = record.result !== undefined && record.result.delivery === 'offline';
  const panelShown = api !== undefined && record.result !== undefined && (offlineTarget || redelivered);
  const delivery = !panelShown && summary.delivery !== undefined && summary.delivery.tone === 'warning' ? summary.delivery : undefined;
  const slim = summary.succeeded && !open;

  // Hover and focus come from the IconButton of dsl-ui (ghost: muted icon, background and content colour on hover, focus ring on keyboard focus, tooltip).
  const actions = (
    <HorizontalStack gap="gap-1" align="items-center">
      {summary.retryable && canRetry && <ButtonAction label="Allow again" variant="secondary" size="sm" onClick={onRetry} />}
      <IconButton icon={<Glyph name={open ? 'chevron-up' : 'chevron-down'} size="px14" />} aria-label="Details" aria-expanded={open} aria-controls={panelId} size="icon-xs" onClick={() => setOpen((v) => !v)} />
      {summary.finished && <IconButton icon={<Glyph name="x" size="px14" />} aria-label="Dismiss" size="icon-xs" onClick={onDismiss} />}
    </HorizontalStack>
  );

  return (
    <LabelledStack as="li" direction="block" label={label ?? `Held request ${row.command}`}>
      {/* `group`: the duration and the buttons of a succeeded card appear when the pointer or the focus is anywhere in the card. */}
      <LabelledStack direction="block" group>
        <Card padding="sm">
          <VerticalStack gap="gap-1">
            <AllowCardHeader command={row.command} record={record} summary={summary} now={now} slim={slim} actions={actions} />
            {!summary.succeeded && !offlineTarget && <AllowProgress record={record} now={now} />}
            {!collapsed && summary.cause !== undefined && <Notice variant={summary.tone === 'danger' ? 'danger' : 'default'} label={summary.cause} />}
            {!collapsed && <AuditNoteLine note={summary.auditNote} />}
            {!collapsed && delivery !== undefined && <Notice variant="warning" label={delivery.cause === undefined ? delivery.text : `${delivery.text} ${delivery.cause}`} />}
            {panelShown && api !== undefined && record.result !== undefined && (
              <OfflineRetryPanel
                api={api}
                result={record.result}
                onDelivered={() => {
                  setRedelivered(true);
                  onDelivered?.();
                }}
                onClose={onDismiss}
              />
            )}
            {warning !== undefined && <Notice variant="warning" label={warning} />}
            {info !== undefined && <Notice variant="info" label={info} />}
            {info !== undefined && infoMore !== undefined && (
              <Collapsible title={infoMore.title}>
                <LabelledStack as="ul" direction="block">
                  {infoMore.lines.map((line, i) => (
                    <LabelledStack as="li" direction="block" key={i} textXs>
                      {line}
                    </LabelledStack>
                  ))}
                </LabelledStack>
              </Collapsible>
            )}
            <LabelledStack direction="block" id={panelId}>{open && <AllowProgressDetails record={record} fixSaid={panelShown} />}</LabelledStack>
          </VerticalStack>
        </Card>
      </LabelledStack>
    </LabelledStack>
  );
}
