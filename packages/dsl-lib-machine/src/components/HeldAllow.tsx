import React from 'react';
import { machineOfRow, refOfRow } from '../lib/requestsTableRows.js';
import type { HeldRequestRow } from './requestRows.js';
import { RowAllow } from './RowAllow.js';
import type { RequestsTableController } from './useRequestsTable.js';
import { withEntry } from './withEntry.js';

/** The Allow of ONE held request, opened by the Allow button of its row. */
export function HeldAllow({ c, saferMode, row }: { c: RequestsTableController; saferMode: boolean; row: HeldRequestRow }) {
  const machine = machineOfRow(row, c.allow);
  return (
    <RowAllow
      row={withEntry(row)}
      machine={machine}
      lifetimeId={c.lifetime.id}
      saferMode={saferMode}
      api={c.api}
      onEvent={(event) => c.progress.handle(row, machine, refOfRow(row), event)}
      onClose={() => c.s.setSelected(null)}
      onDone={(answer) => c.a.allowed(row, answer)}
    />
  );
}
