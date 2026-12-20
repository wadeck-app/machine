import React from 'react';
import { DataTable, Notice, VerticalStack } from '@wadeck-app/dsl-ui';
import { BATCH_LIFETIME_MORE_OPTIONS, BATCH_LIFETIME_OPTIONS } from '../lib/lifetimeChoice.js';
import type { StateFilter } from '../lib/requestsTable.js';
import { emptyTableText } from '../lib/requestsTableText.js';
import { refusedKey, type Capability, type RefusedGroup, type TableRow } from '../lib/requestsTableRows.js';
import type { AllowSetItem } from './requestRows.js';
import type { HeldRequestRow } from './requestRows.js';
import type { PendingRequestRow } from './requestRows.js';
import { DetailedNotice } from './DetailedNotice.js';
import { RequestRowDetails } from './RequestRowDetails.js';
import { AliasTagDock } from './aliasTagVariant.js';
import { RequestsAllowDialogs } from './RequestsAllowDialogs.js';
import { RequestsDenyCard } from './RequestsDenyCard.js';
import { requestsTableColumns } from './RequestsTableColumns.js';
import { RequestsTableFilters } from './RequestsTableFilters.js';
import { usePressedRow } from './usePressedRow.js';
import { useRequestsTable } from './useRequestsTable.js';

export type { RefusedGroup } from '../lib/requestsTableRows.js';

// The ONE table of the Requests page: the held, the answered and the refused requests of every machine the page lists, and the sets of
// commands, as rows of the standard DataTable of dsl-ui. Its own features do the rest: row selection and the batch actions bar (Allow, Deny), sorting (Asked, newest first), the expansion of
// a set row (its entries), the row actions column, the filters slot (FilterChips, SearchBar, the lifetime "Allow for"). Allow of ONE request acts at once with the lifetime of that dropdown (the key held in the page signs,
// else the compact passphrase form of the panel below the table); Allow of several is the confirmation dialog of the page (lifetime, passphrase or the key held in the page, one signature per batch); Deny of a request somebody waits for answers the caller (an optional reason, once for the batch); Deny of a request refused earlier
// only hides the row (a view filter kept in this browser: nothing is signed, nothing is sent).

export interface RequestsTableProps {
  /** This machine: the hidden rows are kept per machine of the page. */
  selfUuid: string | undefined;
  /** The requests held right now, of every machine the page lists (this machine's own, the pulled ones, the reported ones). */
  held: HeldRequestRow[];
  /** Whether Allow is offered for THIS machine. */
  allow?: Capability;
  /** The requests refused earlier, one group per machine. */
  refused: RefusedGroup[];
  /** The sets of commands that callers asked for in one request, with the machine that holds each. */
  sets?: readonly AllowSetItem[];
  /** Safer mode: a flagged lifetime of a set needs a second click. */
  saferMode?: boolean;
  /** The control of the machine filter (the page owns it): drawn first in the row of filters. */
  machineFilter?: React.ReactNode;
  /** Whether each other machine is reachable directly now, by uuid: a badge next to the machine a request is held on, only when the channel is not direct. */
  reachability?: Record<string, { state: string; text: string }>;
  /** Said when the page has no request at all. */
  emptyMessage?: string;
  /** The state chip selected when the page opens: what waits (default); the others are history behind the Refused chip. Tests that need every row pass 'all'. */
  initialState?: StateFilter;
  onRefresh?: (source?: string) => Promise<void>;
}

const NO_SETS: readonly AllowSetItem[] = [];
// DataTable shows the chevron of a row (and opens `renderNode`) only when `expansion` is set: the node is not read, the open row is built by `renderNode`, for every row.
const EXPANSION = { $type: 'SetEntries' } as const;

export function RequestsTable({ selfUuid, held, allow, refused, sets = NO_SETS, saferMode = false, machineFilter, reachability, emptyMessage = 'Nothing is waiting.', initialState = 'waiting', onRefresh }: RequestsTableProps) {
  const c = useRequestsTable({ selfUuid, held, allow, refused, sets, initialState, saferMode, onRefresh });
  const pressed = usePressedRow();
  // A refresh moved another row under the pressed button: nothing is done (a Deny on the wrong request cannot be undone), and the person is told to click again.
  const onRowAction = (action: string, row: TableRow) => {
    if (!pressed.confirms(row.rowId)) {
      c.s.setResult({ tone: 'warning', text: 'The list changed under your click: nothing was denied or allowed. Click again on the row you meant.' });
      return;
    }
    c.a.onAction(action, row);
  };
  const refusedKeys =new Set(refused.flatMap((g) => g.rows.map((r) => refusedKey(g.machine.uuid, r))));
  const emptyText = emptyTableText({ rows: c.rows.length, hiddenCount: c.hiddenCount, stateFilter: c.s.stateFilter, query: c.s.query, shown: c.shown.length, emptyMessage });

  return (
    <VerticalStack gap="gap-3">
      {c.s.result !== null && (c.s.result.details !== undefined ? <DetailedNotice variant={c.s.result.tone} label={c.s.result.text} details={c.s.result.details.join('\n')} /> : <Notice variant={c.s.result.tone} label={c.s.result.text} />)}
      {c.s.dismissError !== null && <Notice variant="danger" label={c.s.dismissError} />}
      {c.hiddenStore.problem !== undefined && <Notice variant="warning" label={`Hidden requests: ${c.hiddenStore.problem}`} />}
      {c.lifetime.problem !== undefined && <Notice variant="warning" label={`Allow lifetime: ${c.lifetime.problem}`} />}
      <DataTable<TableRow>
        rows={c.shown}
        columns={requestsTableColumns(c, reachability)}
        rowKey="rowId"
        emptyMessage={emptyText}
        selectable
        batchActions={[
          { label: 'Allow', action: 'allow', variant: 'primary', options: [...BATCH_LIFETIME_OPTIONS], moreOptions: [...BATCH_LIFETIME_MORE_OPTIONS], mode: 'some', keepSelection: true, appliesTo: 'allowable', disabledReason: 'None of the selected requests can be allowed here: a request that ended or refused cannot be answered' },
          { label: 'Deny', action: 'deny', variant: 'danger-outline', mode: 'some', keepSelection: true, appliesTo: 'denyable', disabledReason: 'None of the selected requests can be denied here' },
        ]}
        onBatchAction={c.a.onBatchAction}
        onAction={onRowAction}
        sortCol="asked"
        sortDir="desc"
        // The standard chevron of every row (single, refused, reported, set): its open row is the facts of the row, the entries of a set below them.
        expansion={EXPANSION}
        renderNode={(_node, ctx) => <RequestRowDetails row={ctx['row'] as TableRow} c={c} reachability={reachability} />}
        filtersTop={<RequestsTableFilters c={c} machineFilter={machineFilter} />}
      />
      {/* A/B `alias-tag` (temporary): the switcher shows while the page has a set. */}
      {sets.length > 0 && <AliasTagDock />}
      <RequestsDenyCard c={c} />
      <RequestsAllowDialogs c={c} saferMode={saferMode} refusedKeys={refusedKeys} />
    </VerticalStack>
  );
}
