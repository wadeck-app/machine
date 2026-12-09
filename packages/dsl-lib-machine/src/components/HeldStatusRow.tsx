import React from 'react';
import { IconButton, Badge, InfoTip, Tooltip } from '@wadeck-app/dsl-ui';
import { Glyph } from './forks/Glyph.js';
import { LabelledStack } from './forks/LabelledStack.js';
import { TextRun } from './forks/TextRun.js';
import { askRisk, choiceFromAsk } from '../lib/callerAsk.js';
import { cardStatus, readOnlyVerdict } from '../lib/quickAllow.js';
import type { HeldRequestRow } from './HeldRequests.js';
import { StdinBadge } from './StdinBadge.js';
import { ShrinkableTooltip } from './forks/ShrinkableTooltip.js';

// The ONE status line of a held card (what is not the command): badges that flag what must be seen before the click, one short grey line, the Details toggle.
// Every fact and every long sentence lives in HeldDetails.

export interface HeldStatusRowProps {
  row: HeldRequestRow;
  /** What is flagged by the lifetime chosen in the select (the ask of the caller has its own badge). */
  choiceFlags: string[];
  open: boolean;
  panelId: string;
  onToggle: () => void;
  /** In a table cell (the unified table of the Requests page): the badges wrap instead of running out of the cell, and the read-only badge keeps its short name (the tooltip says the rest). */
  compact?: boolean;
}

export function HeldStatusRow({ row, choiceFlags, open, panelId, onToggle, compact = false }: HeldStatusRowProps) {
  const readOnly = readOnlyVerdict(row);
  // The chip says Permanent only when nothing else decides the starting lifetime (the caller's ask for a lifetime, a renewal).
  const startedHere = readOnly.readOnly && row.renewal === undefined && (row.ask === undefined || choiceFromAsk(row.ask) === undefined);
  const callerRisk = row.ask !== undefined ? askRisk(row.ask) : undefined;
  const status = cardStatus({ shell: row.shell, ...(row.renewal !== undefined ? { renewal: row.renewal } : {}), ...(row.ask !== undefined ? { ask: row.ask } : {}), ...(row.commandTruncated === true ? { commandTruncated: true } : {}) });
  return (
    <LabelledStack direction="row" gap="1.5" shrinkable textXs align={compact ? 'start' : 'center'}>
      <LabelledStack direction="row" gap="1.5" grow align="center" wrap={compact}>
      {/* Part of what the Allow signs, asked by the caller: first on the line, visible with Details closed (user feedback 2026-12-06). */}
      {row.inputDecl !== undefined && <StdinBadge decl={row.inputDecl} compact={compact} />}
      {row.renewal !== undefined && (
        <LabelledStack direction="block" testId="renewal-badge">
          <Badge label="Renewal" variant="warning" tone="subtle" />
        </LabelledStack>
      )}
      {callerRisk !== undefined && (
        <LabelledStack direction="block" role="note" testId="caller-ask-warning">
          <Badge label={`Caller asks: ${callerRisk}`} variant="warning" tone="subtle" />
        </LabelledStack>
      )}
      {/* The choice that is the caller's own ask is already flagged by its badge: only a DIFFERENT flagged choice is added. */}
      {choiceFlags.filter((f) => f !== callerRisk).map((f) => (
        <LabelledStack key={f} direction="block" role="note" testId="choice-warning">
          <Badge label={`Chosen: ${f}`} variant="warning" tone="subtle" />
        </LabelledStack>
      ))}
      {/* Neutral on purpose: it informs, it never warns. The rule that matched is in the tooltip so the owner sees WHY; the select below can still be changed. */}
      {readOnly.readOnly && (
        <LabelledStack direction="row" noShrink align="center" gap="0.5">
          <LabelledStack direction="block" testId="read-only-chip">
            <Badge label={compact ? 'read-only' : `read-only (recognised)${startedHere ? ': permanent by default' : ''}`} variant="default" tone="subtle" />
          </LabelledStack>
          <InfoTip label="About: read-only (recognised)" text={`${readOnly.why}${startedHere ? ' Allow starts from Permanent for it; you can pick anything else, and nothing is signed until you click.' : " The caller's own ask or the entry being renewed decides the starting lifetime instead."}`} />
        </LabelledStack>
      )}
      {/* A notice of another machine: the word as a badge, what it means in its tooltip (no sentence on the line). */}
      {row.note !== undefined && <Badge label={row.noteShort ?? 'Reported'} variant="default" tone="subtle" title={row.note} />}
      {status !== '' && <ShrinkableTooltip content={status} maxWidth="md" describe={false}><TextRun testId="held-status" shrinkable tone="muted" wrap={compact ? 'words' : 'truncate'} text={status} /></ShrinkableTooltip>}
      </LabelledStack>
      <LabelledStack direction="block" pushEnd noShrink>
        <IconButton icon={<Glyph name={open ? 'chevron-up' : 'chevron-down'} size="px14" />} aria-label="Details" aria-expanded={open} aria-controls={panelId} size="icon-xs" onClick={onToggle} />
      </LabelledStack>
    </LabelledStack>
  );
}
