import React from 'react';
import { Badge, type BadgeVariant, HorizontalStack, InfoTip, type TableColumn, Text, Tooltip, VerticalStack } from '@wadeck-app/dsl-ui';
import { LabelledStack } from './forks/LabelledStack.js';
import type { ActivityRowData } from '../lib/activityQuery.js';
import { MachineName } from './MachineName.js';

const RESULT_VARIANT: Record<ActivityRowData['tone'], BadgeVariant> = { success: 'success', warning: 'warning', danger: 'danger', neutral: 'default' };
const EXIT_VARIANT: Record<ActivityRowData['exitTone'], BadgeVariant> = { ok: 'success', fail: 'danger', none: 'default' };

/** A result longer than this (`connection-lost` is 15) is shown as its outcome; the whole text goes to the info tip. */
const MAX_BADGE_CHARS = 16;

export const COLUMNS: Array<TableColumn<ActivityRowData>> = [
  { key: 'whenText', label: 'When', muted: true, nowrap: true, render: (r) => <Tooltip content={r.ts}><Text tone="inherit" text={r.whenText} /></Tooltip> },
  {
    key: 'fromText',
    label: 'From -> To',
    nowrap: true,
    // Two intentional lines (the direction and the shell are short facts of the route, a column each made the table scroll sideways): the second one is muted.
    render: (r) => (
      <>
        <MachineName name={r.fromText} /> &rarr; <MachineName name={r.toText} />
        <VerticalStack gap="gap-0">
          <HorizontalStack gap="gap-1" align="items-center">
            <Badge label={r.directionText.toLowerCase()} variant="default" tone="subtle" />
            <Badge label={r.shell === '' ? '-' : r.shell} variant="default" tone="subtle" />
          </HorizontalStack>
        </VerticalStack>
      </>
    ),
  },
  // `wrap: 'words'`: the cell breaks between words (the DataTable default breaks at ANY character: "versi/on"); a token longer than the cell is still broken.
  { key: 'command', label: 'Command', mono: true, wrap: 'words', render: (r) => (r.expanded === undefined ? (r.command === '' ? '-' : r.command) : <VerticalStack gap="gap-1"><Text tone="inherit" wrap="anywhere" text={r.command} /><Text mono size="xs" tone="muted" wrap="anywhere" text={`= ${r.expanded}`} /></VerticalStack>) },
  {
    key: 'resultText',
    label: 'Result',
    nowrap: true,
    render: (r) => {
      // One short badge (a cell must neither wrap nor push the table past the page, scripts/check-layout.mjs): a long result (an error with its cause) shows its outcome only.
      const long = r.resultText.length > MAX_BADGE_CHARS;
      const explanation = [long ? r.resultText : '', r.detailText].filter((s) => s !== '').join('. ');
      return (
        <HorizontalStack gap="gap-1" align="items-center">
          <Badge label={long ? r.outcome : r.resultText} variant={RESULT_VARIANT[r.tone]} tone="subtle" />
          {/* The sentence is never lost: it is the text of the info tip. */}
          {explanation !== '' && <InfoTip label="About this result" text={explanation} />}
        </HorizontalStack>
      );
    },
  },
  { key: 'exitText', label: 'Exit', nowrap: true, render: (r) => <LabelledStack as="span" direction="block" data={{ 'data-exit': '' }}><Badge label={r.exitText} variant={EXIT_VARIANT[r.exitTone]} tone="subtle" title={r.exitTitle} /></LabelledStack> },
  {
    key: 'ranText',
    label: 'Ran for',
    nowrap: true,
    render: (r) => (
      <>
        <Tooltip content={r.ranTitle}><Text tone="inherit" text={r.ranText} /></Tooltip>
        {/* The wait for approval: a muted second line, nothing when the request was not held. */}
        {r.waitedText !== '-' && r.waitedText !== '' ? (
          <LabelledStack direction="block">
            <Text tone="muted" size="xs" text={`wait ${r.waitedText}`} />
          </LabelledStack>
        ) : null}
      </>
    ),
  },
];
