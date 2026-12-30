import React from 'react';
import { entryTextOf } from '../lib/genericAllow.js';
import { REFUSED_ID } from '../lib/requestsTableRows.js';
import { failureBannerText, toastText } from '../lib/rowProgress.js';
import { BatchAllowDialog } from './BatchAllowDialog.js';
import type { HeldRequestRow } from './requestRows.js';
import type { RequestsTableController } from './useRequestsTable.js';

/** The confirmation dialog of the Allow of several rows and of the sets (lifetime, passphrase or the key held in the page, one signature per batch). */
export function BatchAllow({ c, refusedKeys }: { c: RequestsTableController; refusedKeys: ReadonlySet<string> }) {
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
