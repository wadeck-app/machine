import React from 'react';
import { lifeLabel, lifeWord } from '@wadeck-app/machine-core/src/lifeStatus.js';
import { Badge, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { partlyAllowed } from '../lib/allowSetFlow.js';
import { provenanceLabel } from '../lib/setProvenance.js';
import { STATE_LABEL } from '../lib/requestsTable.js';
import { leftText, refusedKey, type TableRow } from '../lib/requestsTableRows.js';
import { rowProgressOf, type RowProgress } from '../lib/rowProgress.js';
import type { RequestsTableController } from './useRequestsTable.js';

const URGENT_SECONDS = 30;
// What the Refused badge means, in one sentence: nobody waits on these, Allow only changes the list for the next call.
const REFUSED_HINT = 'Tried to run, not in the allowed list. Nobody waits. Allow adds it for next time.';

// What the row says of its Allow, as the word of the State cell (the line under the command is RequestCommandCell).
function progressOf(r: TableRow, c: RequestsTableController): RowProgress | undefined {
  if (r.src.kind === 'refused') {
    const result = c.s.undelivered[refusedKey(r.src.group.machine.uuid, r.src.row)];
    return result === undefined ? undefined : rowProgressOf({ machineName: result.target.name, held: false, startedAt: 0, signed: true, timedOut: false, result, finishedAt: 0 }, 0);
  }
  const entry = r.src.kind === 'held' ? c.progress.entries[r.src.row.id] : undefined;
  return entry === undefined ? undefined : rowProgressOf(entry.record, c.progress.now);
}

export function RequestStateCell({ r, c }: { r: TableRow; c: RequestsTableController }) {
  // An Allow in progress or ended on this row: its word replaces the state ("Signing", "Not delivered", "Not signed"), nothing else.
  const rp = progressOf(r, c);
  // A set whose policy is signed and not yet installed by its machine (the line above the table says which).
  if (r.src.kind === 'set' && r.src.answered) {
    return <Badge label="Allowing" variant="info" tone="subtle" />;
  }
  if (rp !== undefined) {
    return <Badge label={rp.label} variant={rp.variant} tone="subtle" />;
  }
  const left = r.src.kind === 'held' || r.src.kind === 'set' ? r.src.left : undefined;
  const partly = r.src.kind === 'set' && r.state === 'waiting' ? partlyAllowed(r.src.item.set.entries) : undefined;
  const variant = r.state === 'refused' ? 'default' : r.state === 'answered' ? 'info' : r.expired ? 'danger' : left !== undefined && left <= URGENT_SECONDS ? 'danger' : 'warning';
  return (
    <VerticalStack gap="gap-0.5" align="items-start">
      {/* "Partly allowed (n of m)": the chip keeps the column narrow (the Command column gives way at 1024 px), the count is the line under it and the whole label is its tooltip. */}
      <Badge label={r.expired ? lifeWord('expired') : partly !== undefined ? lifeWord('partly-allowed') : STATE_LABEL[r.state]} variant={variant} tone="subtle" title={partly !== undefined ? lifeLabel({ state: 'partly-allowed', ...partly }) : r.state === 'refused' && !r.expired ? REFUSED_HINT : undefined} />
      {partly !== undefined && !r.expired && <Text size="xs" tone="muted" text={`${partly.done} of ${partly.of} allowed`} />}
      {r.state === 'waiting' && left !== undefined && !r.expired && <Text size="xs" tone="muted" text={leftText(left)} />}
      {/* A set that was not read live (MACH-250): not delivered yet, or as of the last read. */}
      {r.src.kind === 'set' && r.src.item.set.provenance !== undefined && <Text size="xs" tone="muted" text={provenanceLabel(r.src.item.set.provenance, Math.floor(Date.now() / 1000))} />}
    </VerticalStack>
  );
}
