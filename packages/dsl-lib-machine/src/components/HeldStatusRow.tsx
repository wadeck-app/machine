import React from 'react';
import { Icon, IconButton, Badge, InfoTip, Tooltip } from '@wadeck-app/dsl-ui';
import { LabelledStack } from './forks/LabelledStack.js';
import { TextRun } from './forks/TextRun.js';
import { askRisk, choiceFromAsk } from '../lib/callerAsk.js';
import { cardStatus, READ_ONLY_COMPACT_TIP, readOnlyVerdict } from '../lib/quickAllow.js';
import { MAX_INLINE_BADGES } from '../lib/requestsTable.js';
import type { HeldRequestRow } from './HeldRequests.js';
import { StdinBadge } from './StdinBadge.js';

// The ONE status line of a held card (what is not the command): badges that flag what must be seen before the click, one short grey line, the Details toggle.
// Every fact and every long sentence lives in HeldDetails.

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
      <LabelledStack key="renewal" direction="block" testId="renewal-badge">
        <Badge label="Renewal" variant="warning" tone="subtle" />
      </LabelledStack>,
    );
  }
  if (callerRisk !== undefined) {
    badges.push(
      <LabelledStack key="caller-ask" direction="block" role="note" testId="caller-ask-warning">
        <Badge label={`Caller asks: ${callerRisk}`} variant="warning" tone="subtle" />
      </LabelledStack>,
    );
  }
  // The choice that is the caller's own ask is already flagged by its badge: only a DIFFERENT flagged choice is added.
  for (const f of choiceFlags.filter((c) => c !== callerRisk)) {
    badges.push(
      <LabelledStack key={`choice-${f}`} direction="block" role="note" testId="choice-warning">
        <Badge label={`Chosen: ${f}`} variant="warning" tone="subtle" />
      </LabelledStack>,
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
      <LabelledStack key="read-only" direction="row" noShrink align="center" gap="0.5">
        <LabelledStack direction="block" testId="read-only-chip">
          <Badge label={compact ? 'read-only' : `read-only (recognised)${startedHere ? ': permanent by default' : ''}`} variant="default" tone="subtle" />
        </LabelledStack>
        <InfoTip label="About: read-only (recognised)" text={compact ? READ_ONLY_COMPACT_TIP : `${readOnly.why}${startedHere ? ' Allow starts from Permanent for it; you can pick anything else, and nothing is signed until you click.' : " The caller's own ask or the entry being renewed decides the starting lifetime instead."}`} />
      </LabelledStack>,
    );
  }
  if (!compact && reported !== null) {
    badges.push(reported);
  }
  return (
    <LabelledStack direction="row" gap="1.5" shrinkable textXs align={compact ? 'start' : 'center'}>
      <LabelledStack direction="row" gap="1.5" grow align="center" wrap={compact}>
      {badges.slice(0, compact ? MAX_INLINE_BADGES : badges.length)}
      {/* In a table cell the status line is a line of the open row (a long grey sentence under every command was the wall of text of #317). */}
      {status !== '' && !compact && <Tooltip content={status} maxWidth="md" describe={false} shrinkable><TextRun testId="held-status" shrinkable tone="muted" wrap={compact ? 'words' : 'truncate'} text={status} /></Tooltip>}
      </LabelledStack>
      {onToggle !== undefined && (
        <LabelledStack direction="block" pushEnd noShrink>
          <IconButton icon={<Icon name={open ? 'chevron-up' : 'chevron-down'} size="sm" />} aria-label="Details" aria-expanded={open} {...(panelId !== undefined ? { 'aria-controls': panelId } : {})} size="icon-xs" onClick={onToggle} />
        </LabelledStack>
      )}
    </LabelledStack>
  );
}
