import React from 'react';
import { Badge } from '@wadeck-app/dsl-ui';
import { whoCanRun, withdrawHint } from '../lib/allowedDetail.js';
import type { AllowedEntryData } from './AllowedList.js';

/** Variant `chips`: who may run the entry, the details in the tooltip. */
export function WhoBadge({ row, canEdit }: { row: AllowedEntryData; canEdit: boolean }) {
  const hint = withdrawHint(row, canEdit);
  const withdraw = hint === undefined ? '' : ` Withdraw: ${'command' in hint ? hint.command : hint.reason}.`;
  return <Badge label={row.peerName === '' ? 'every peer' : whoCanRun(row)} variant="default" tone="subtle" focusable title={`${row.listTitle}, place #${row.index}.${withdraw}`} />;
}
