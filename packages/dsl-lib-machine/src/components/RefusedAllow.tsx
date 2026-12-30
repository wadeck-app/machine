import React from 'react';
import { entryTextOf } from '../lib/genericAllow.js';
import type { RefusedGroup } from '../lib/requestsTableRows.js';
import { failureBannerText } from '../lib/rowProgress.js';
import type { PendingRequestRow } from './requestRows.js';
import { RowAllow } from './RowAllow.js';
import type { RequestsTableController } from './useRequestsTable.js';
import { withEntry } from './withEntry.js';

/** The Allow of ONE request refused earlier. */
export function RefusedAllow({ c, saferMode, target }: { c: RequestsTableController; saferMode: boolean; target: { row: PendingRequestRow; group: RefusedGroup } }) {
  const { row, group } = target;
  return (
    <RowAllow
      row={withEntry(row)}
      machine={group.allow.machine}
      lifetimeId={c.lifetime.id}
      saferMode={saferMode}
      api={c.api}
      onEvent={(event) => {
        // The row stays in the table until its machine answered: a failure after the signature is told in the line above the table.
        if (event.type === 'failed') {
          c.s.setResult({ tone: 'danger', text: failureBannerText(row.command, group.allow.machine.name, event.message) });
        }
      }}
      onClose={() => c.s.setSelectedRefused(null)}
      onAlreadyAllowed={() => c.a.alreadyAllowed(row, group)}
      onDone={(answer) => c.a.doneRefused(row, group, answer, entryTextOf(row, 'generic'))}
    />
  );
}
