import React from 'react';
import { Text } from '@wadeck-app/dsl-ui';
import { entriesLeft } from '../lib/allowSetFlow.js';
import type { TableRow } from '../lib/requestsTableRows.js';
import { BlockedAllowNote } from './BlockedAllowNote.js';
import { CommandCell } from './CommandCell.js';
import { HeldProgressNotice } from './HeldProgressNotice.js';
import { HeldStatusRow } from './HeldStatusRow.js';
import { RefusedRowBody } from './RefusedRowBody.js';
import type { RequestsTableController } from './useRequestsTable.js';

export function CommandBody({ r, c }: { r: TableRow; c: RequestsTableController }) {
  const src = r.src;
  if (src.kind === 'set') {
    const item = src.item;
    const left = entriesLeft(item.set.entries);
    const st = c.setTicks.stateOf(item);
    // A set ticked only in part says so on its row (the open row says which): the box of the row cannot be half ticked, so this line is the partial state.
    const partial = r.state === 'waiting' && item.canAllow && !r.expired && st.state === 'some';
    return (
      <CommandCell text={item.set.name} set={{ count: left.length, total: item.set.entries.length, ...(item.set.tool !== undefined ? { tool: item.set.tool } : {}), stdinCount: left.filter((e) => e.stdin !== undefined).length }}>
        {partial && <Text size="xs" tone="muted" data={{ testid: 'set-row-partial' }} text={`${st.ticked} of ${st.total} ticked`} />}
      </CommandCell>
    );
  }
  if (src.kind === 'held') {
    const h = src.row;
    return (
      <CommandCell text={h.command} {...(h.expanded !== undefined ? { expanded: h.expanded } : {})} {...(h.expansionNote !== undefined ? { expansionNote: h.expansionNote } : {})}>
        {src.answered ? (
          <HeldProgressNotice h={h} c={c} />
        ) : (
          <>
            <HeldStatusRow compact row={h} choiceFlags={[]} />
            {!r.canAllow && <BlockedAllowNote machine={r.to} nextCommand={h.nextCommand} nextWhere={h.nextWhere} />}
          </>
        )}
      </CommandCell>
    );
  }
  return <RefusedRowBody r={r} c={c} />;
}
