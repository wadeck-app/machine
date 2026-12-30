import React from 'react';
import { refusedKey } from '../lib/requestsTableRows.js';
import { BatchAllow } from './BatchAllow.js';
import { HeldAllow } from './HeldAllow.js';
import { RefusedAllow } from './RefusedAllow.js';
import type { RequestsTableController } from './useRequestsTable.js';

/** The three Allow dialogs of the table: of one held request, of one refused request, of a batch. At most the ones the person opened are drawn. */
export function RequestsAllowDialogs({ c, saferMode, refusedKeys }: { c: RequestsTableController; saferMode: boolean; refusedKeys: ReadonlySet<string> }) {
  const { selected, selectedRefused } = c.s;
  return (
    <>
      {selected !== null && (selected.machine !== undefined || c.allow !== undefined) && <HeldAllow key={selected.id} c={c} saferMode={saferMode} row={selected} />}
      {selectedRefused !== null && <RefusedAllow key={refusedKey(selectedRefused.group.machine.uuid, selectedRefused.row)} c={c} saferMode={saferMode} target={selectedRefused} />}
      {c.s.batch !== null && <BatchAllow key={[...c.s.batch.items.map((i) => i.row.id), ...c.s.batch.sets.map((i) => i.set.id), c.s.batch.choice?.kind ?? '', c.s.batch.choice?.customText ?? '', c.s.batch.auto === true ? 'auto' : ''].join('|')} c={c} refusedKeys={refusedKeys} />}
    </>
  );
}
