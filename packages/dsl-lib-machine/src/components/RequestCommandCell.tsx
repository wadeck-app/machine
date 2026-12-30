import React from 'react';
import { Text } from '@wadeck-app/dsl-ui';
import { timesCaption } from '../lib/requestsTable.js';
import type { TableRow } from '../lib/requestsTableRows.js';
import { CommandBody } from './CommandBody.js';
import type { RequestsTableController } from './useRequestsTable.js';

// The Command cell of a row: the command, how many times it was asked, and under it what the row says of its Allow (progress, delivery, warnings) or why it is not offered.

export function RequestCommandCell({ row, c }: { row: TableRow; c: RequestsTableController }) {
  return (
    <>
      <CommandBody r={row} c={c} />
      {/* How many times it was asked, only when more than once ("x2"): a muted suffix, not a column (the command needs the room). */}
      {timesCaption(row.timesText) !== '' && <Text size="xs" tone="muted" text={timesCaption(row.timesText)} />}
    </>
  );
}
