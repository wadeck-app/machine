import React from 'react';
import { Collapsible, KeyValueList, VerticalStack } from '@wadeck-app/dsl-ui';
import { expansionItems } from '../lib/requestExpansion.js';
import type { TableRow } from '../lib/requestsTableRows.js';
import { factsOf } from '../lib/requestsTableText.js';
import { DomSlot } from './forks/DomSlot.js';
import { LabelledStack } from './forks/LabelledStack.js';
import type { RequestsTableController } from './useRequestsTable.js';

/** The open row of the table: the facts of the request (or of the set), and below them the card of a set (mounted once by RequestsSetCards, shown here through its slot). */
export function RequestRowDetails({ row, c, reachability }: { row: TableRow; c: RequestsTableController; reachability: Record<string, { state: string; text: string }> | undefined }) {
  const items = expansionItems(factsOf(row, reachability), c.now);
  const shown = items.filter((i) => i.fold !== true);
  const folded = items.filter((i) => i.fold === true);
  return (
    // The open row asks for no width: its texts that do not break (a long command, a set name) or that are cut with an ellipsis would otherwise widen the whole table beyond its container.
    <LabelledStack direction="block" contained>
      <VerticalStack gap="gap-2">
        {shown.length > 0 && <KeyValueList ariaLabel={`Details of ${row.command}`} items={shown} />}
        {folded.length > 0 && (
          <Collapsible title="More details">
            <KeyValueList ariaLabel={`More details of ${row.command}`} items={folded} />
          </Collapsible>
        )}
        {row.src.kind === 'set' && <DomSlot el={c.slotOf(row.src.item.set.id)} />}
      </VerticalStack>
    </LabelledStack>
  );
}
