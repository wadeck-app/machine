import React from 'react';
import { entryTextOf } from '../lib/genericAllow.js';
import { machineOfRow, refOfRow, refusedKey, REFUSED_ID, type RefusedGroup } from '../lib/requestsTableRows.js';
import { failureBannerText, toastText } from '../lib/rowProgress.js';
import { BatchAllowDialog } from './BatchAllowDialog.js';
import type { PendingRequestRow } from './requestRows.js';
import type { HeldRequestRow } from './requestRows.js';
import { RowAllow } from './RowAllow.js';
import type { RequestsTableController } from './useRequestsTable.js';

// The command of a row as the Allow signs it: the typed entry when the request is a generic one.
const withEntry = <R extends { shell?: string; command: string; renewal?: unknown; commandTruncated?: boolean }>(row: R): R & { typed?: true } => {
  const entry = entryTextOf(row, 'generic');
  return { ...row, command: entry, ...(entry !== row.command ? { typed: true as const } : {}) };
};

/** The Allow of ONE held request, opened by the Allow button of its row. */
function HeldAllow({ c, saferMode, row }: { c: RequestsTableController; saferMode: boolean; row: HeldRequestRow }) {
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

/** The Allow of ONE request refused earlier. */
function RefusedAllow({ c, saferMode, target }: { c: RequestsTableController; saferMode: boolean; target: { row: PendingRequestRow; group: RefusedGroup } }) {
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

/** The confirmation dialog of the Allow of several rows and of the sets (lifetime, passphrase or the key held in the page, one signature per batch). */
function BatchAllow({ c, refusedKeys }: { c: RequestsTableController; refusedKeys: ReadonlySet<string> }) {
  const batch = c.s.batch;
  if (batch === null) {
    return null;
  }
  return (
    <BatchAllowDialog
      {...(batch.choice !== undefined ? { initialChoice: batch.choice } : {})}
      autoSign={batch.auto === true}
      items={batch.items}
      sets={batch.sets}
      selections={batch.selections}
      onSetsSigned={c.a.onSetsSigned}
      onSetsDone={c.a.onSetsDone}
      entryOf={(row) => (row.id.startsWith(REFUSED_ID) ? row.command : entryTextOf(row, 'generic'))}
      api={c.api}
      onEvent={(item, event) => {
        // Signed: the rows have their own progress now, the selection is no longer needed (a cancelled dialog keeps it).
        if (event.type === 'signed') {
          c.a.clearedFromBatch();
        }
        if (!item.row.id.startsWith(REFUSED_ID)) {
          c.progress.handle(item.row as HeldRequestRow, item.machine, item.machineRef, event);
        } else if (event.type === 'failed') {
          c.s.setResult({ tone: 'danger', text: failureBannerText(item.row.command, item.machine.name, event.message) });
        }
      }}
      onDone={(item, answer) => {
        if (!item.row.id.startsWith(REFUSED_ID)) {
          c.a.allowed(item.row as HeldRequestRow, answer);
          return;
        }
        const key = item.row.id.slice(REFUSED_ID.length);
        if (refusedKeys.has(key)) {
          c.s.setAllowedRefused((prev) => new Set(prev).add(key));
          c.a.say(toastText(item.row.command, item.machine.name));
        }
      }}
      onClose={() => c.s.setBatch(null)}
    />
  );
}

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
