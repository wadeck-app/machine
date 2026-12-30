import React from 'react';
import { Text, Tooltip } from '@wadeck-app/dsl-ui';
import { summaryParts, withdrawHint } from '../lib/allowedDetail.js';
import type { AllowedEntryData } from './AllowedList.js';

/** Variant `line`: the muted summary under the command, with the withdraw hint in its tooltip. */
export function SummaryLine({ row, canEdit }: { row: AllowedEntryData; canEdit: boolean }) {
  const hint = withdrawHint(row, canEdit);
  const withdraw = hint === undefined ? '' : ` Withdraw: ${'command' in hint ? hint.command : hint.reason}.`;
  return (
    <Tooltip content={`${row.listTitle}, place #${row.index}.${withdraw}`}>
      <Text block size="sm" tone="muted" text={summaryParts(row).join(' | ')} />
    </Tooltip>
  );
}
