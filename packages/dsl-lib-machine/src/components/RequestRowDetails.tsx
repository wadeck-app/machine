import React from 'react';
import { KeyValueList, VerticalStack } from '@wadeck-app/dsl-ui';
import { expansionItems } from '../lib/requestExpansion.js';
import type { TableRow } from '../lib/requestsTableRows.js';
import { factsOf } from '../lib/requestsTableText.js';
import { AllowSetPanel } from './AllowSetPanel.js';
import { FieldsTable } from './FieldList.js';
import { LabelledStack } from './forks/LabelledStack.js';
import type { RequestsTableController } from './useRequestsTable.js';

/** The open row of the table: the facts of the request (or of the set), and below them the entries of a set to read and tick (the ticks live in the table: a folded row keeps them). */
export function RequestRowDetails({ row, c, reachability }: { row: TableRow; c: RequestsTableController; reachability: Record<string, { state: string; text: string }> | undefined }) {
  const items = expansionItems(factsOf(row, reachability), c.now);
  // A set shows the list of each entry under that entry.
  const fields = row.src.kind === 'set' ? undefined : row.src.row.inputDecl?.fields;
  return (
    // The open row asks for no width: its texts that do not break (a long command, a set name) or that are cut with an ellipsis would otherwise widen the whole table beyond its container.
    <LabelledStack direction="block" contained>
      <VerticalStack gap="gap-2">
        {items.length > 0 && <KeyValueList ariaLabel={`Details of ${row.command}`} items={items} />}
        {fields !== undefined && <FieldsTable command={row.command} fields={fields} />}
        {row.src.kind === 'set' &&<AllowSetPanel item={row.src.item} left={row.src.left} ticks={c.setTicks} />}
      </VerticalStack>
    </LabelledStack>
  );
}
