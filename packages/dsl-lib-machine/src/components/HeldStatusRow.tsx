import React from 'react';
import { Icon, IconButton, Badge, HorizontalStack, InfoTip, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { askRisk, choiceFromAsk } from '../lib/callerAsk.js';
import { cardStatus, READ_ONLY_COMPACT_TIP, readOnlyVerdict } from '../lib/quickAllow.js';
import { MAX_INLINE_BADGES } from '../lib/requestsTable.js';
import type { HeldRequestRow } from './HeldRequests.js';
import { StdinBadge } from './StdinBadge.js';

// The ONE status line of a held card (what is not the command): badges that flag what must be seen before the click, one short grey line, the Details toggle.
// Every fact and every long sentence lives in HeldDetails.

type ItemSize = NonNullable<React.ComponentProps<typeof HorizontalStack>['itemSizes']>[number];

export interface HeldStatusRowProps {
  row: HeldRequestRow;
  /** What is flagged by the lifetime chosen in the select (the ask of the caller has its own badge). */
  choiceFlags: string[];
  /** The Details chevron of a card (layout A). Absent: no chevron (the open row of the table says the rest). */
  open?: boolean;
  panelId?: string;
  onToggle?: () => void;
  /** In a table cell (the unified table of the Requests page): the badges wrap instead of running out of the cell, and the read-only badge keeps its short name (the tooltip says the rest). */
  compact?: boolean;
}

export function HeldStatusRow({ row, choiceFlags, open = false, panelId, onToggle, compact = false }: HeldStatusRowProps) {
  const readOnly = readOnlyVerdict(row);
  // The chip says Permanent only when nothing else decides the starting lifetime (the caller's ask for a lifetime, a renewal).
  const startedHere = readOnly.readOnly && row.renewal === undefined && (row.ask === undefined || choiceFromAsk(row.ask) === undefined);
  const callerRisk = row.ask !== undefined ? askRisk(row.ask) : undefined;
  const status = cardStatus({ shell: row.shell, ...(row.renewal !== undefined ? { renewal: row.renewal } : {}), ...(row.ask !== undefined ? { ask: row.ask } : {}), ...(row.commandTruncated === true ? { commandTruncated: true } : {}) });
  // In the order of what must be seen first (what the Allow signs, then what the caller asked, then where the row comes from, then what only informs). In a table cell
  // only the first MAX_INLINE_BADGES are drawn: the rest is in the grey status line below (renewal, the caller's ask) or in Details; the card of layout A draws all of them.
  const badges: React.ReactNode[] = [];
  // Part of what the Allow signs, asked by the caller: first on the line, visible with Details closed (user feedback 2026-12-06).
  if (row.inputDecl !== undefined) {
    badges.push(<StdinBadge key="stdin" decl={row.inputDecl} compact={compact} />);
  }
  if (row.renewal !== undefined) {
    badges.push(
      <VerticalStack key="renewal" gap="gap-0" data-testid="renewal-badge">
        <Badge label="Renewal" variant="warning" tone="subtle" />
      </VerticalStack>,
    );
  }
  if (callerRisk !== undefined) {
    badges.push(
      <VerticalStack key="caller-ask" gap="gap-0" role="note" data-testid="caller-ask-warning">
        <Badge label={`Caller asks: ${callerRisk}`} variant="warning" tone="subtle" />
      </VerticalStack>,
    );
  }
  // The choice that is the caller's own ask is already flagged by its badge: only a DIFFERENT flagged choice is added.
  for (const f of choiceFlags.filter((c) => c !== callerRisk)) {
    badges.push(
      <VerticalStack key={`choice-${f}`} gap="gap-0" role="note" data-testid="choice-warning">
        <Badge label={`Chosen: ${f}`} variant="warning" tone="subtle" />
      </VerticalStack>,
    );
  }
  // A notice of another machine: the word as a badge, what it means in its tooltip (no sentence on the line).
  const reported = row.note !== undefined ? <Badge key="reported" label={row.noteShort ?? 'Reported'} variant="default" tone="subtle" title={row.note} /> : null;
  // In a table cell where the badges are capped, what says the row is not read live comes before what only informs.
  if (compact && reported !== null) {
    badges.push(reported);
  }
  // Neutral on purpose: it informs, it never warns, so it goes last. The rule that matched is in the tooltip so the owner sees WHY; the select below can still be changed.
  if (readOnly.readOnly) {
    badges.push(
      <HorizontalStack key="read-only" align="items-center" gap="gap-0.5">
        <Badge label={compact ? 'read-only' : `read-only (recognised)${startedHere ? ': permanent by default' : ''}`} variant="default" tone="subtle" data={{ testid: 'read-only-chip' }} />
        <InfoTip label="About: read-only (recognised)" text={compact ? READ_ONLY_COMPACT_TIP : `${readOnly.why}${startedHere ? ' Allow starts from Permanent for it; you can pick anything else, and nothing is signed until you click.' : " The caller's own ask or the entry being renewed decides the starting lifetime instead."}`} />
      </HorizontalStack>,
    );
  }
  if (!compact && reported !== null) {
    badges.push(reported);
  }
  const shown = badges.slice(0, compact ? MAX_INLINE_BADGES : badges.length);
  const showStatus = status !== '' && !compact;
  return (
    <HorizontalStack gap="gap-1.5" align={compact ? 'items-start' : 'items-center'} itemSizes={['flex', 'end']}>
      {/* The read-only chip keeps its width (auto); the other badges stay unsized (a sized child is wrapped in a block div, which adds a line strut under an inline badge); the grey status line shrinks, cut with an ellipsis (it shows whole in its own tooltip when cut). */}
      <HorizontalStack gap="gap-1.5" align="items-center" wrap={compact} itemSizes={[...shown.map((node): ItemSize | undefined => (React.isValidElement(node) && node.key === 'read-only' ? 'auto' : undefined)), ...(showStatus ? (['shrink'] as ItemSize[]) : [])]}>
        {shown}
        {/* In a table cell the status line is a line of the open row (a long grey sentence under every command was the wall of text of #317). */}
        {showStatus && <Text truncate size="xs" tone="muted" data={{ testid: 'held-status' }} text={status} />}
      </HorizontalStack>
      {/* In a flex row of its own: the `end` item is a block div, and an inline button directly in it would sit on a text baseline (a line strut under it). */}
      {onToggle !== undefined && (
        <HorizontalStack gap="gap-0">
          <IconButton icon={<Icon name={open ? 'chevron-up' : 'chevron-down'} size="sm" />} aria-label="Details" aria-expanded={open} {...(panelId !== undefined ? { 'aria-controls': panelId } : {})} size="icon-xs" onClick={onToggle} />
        </HorizontalStack>
      )}
    </HorizontalStack>
  );
}
