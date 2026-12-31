import React, { useState } from 'react';
import { ButtonAction, DataTable, HorizontalStack, Notice, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { withActorSamples } from '../lib/actorSample.js';
import { BAR_ALLOW_OFF, BAR_DENY_OFF } from '../lib/allowOffReason.js';
import { BATCH_LIFETIME_MORE_OPTIONS, BATCH_LIFETIME_OPTIONS } from '../lib/lifetimeChoice.js';
import type { StateFilter } from '../lib/requestsTable.js';
import { emptyTableText } from '../lib/requestsTableText.js';
import { refusedKey, type Capability, type RefusedGroup, NOT_SELECTABLE_REASON, type TableRow } from '../lib/requestsTableRows.js';
import type { AllowSetItem } from './requestRows.js';
import type { HeldRequestRow } from './requestRows.js';
import type { PendingRequestRow } from './requestRows.js';
import { ActorAllow } from './ActorAllow.js';
import { ActorDetails } from './ActorDetails.js';
import { DetailedNotice } from './DetailedNotice.js';
import { RequestRowDetails } from './RequestRowDetails.js';
import { RequestsAllowDialogs } from './RequestsAllowDialogs.js';
import { RequestsDenyCard } from './RequestsDenyCard.js';
import { requestsTableColumns } from './RequestsTableColumns.js';
import { RequestsTableFilters } from './RequestsTableFilters.js';
import { useNarrowWindow } from './useNarrowWindow.js';
import { useRequestsTable } from './useRequestsTable.js';
import type { BadgeSources } from './useRequestsRows.js';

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
  /** The lists of EVERY machine, whatever the machine filter: the figure next to "Requests" in the side menu is the number of rows they make once what the owner hid, answered or allowed here is taken out. Absent: no figure. */
  badge?: BadgeSources;
  /** Days after which a refusal is hidden (decision 212), said on the "hidden" line. */
  refusedKeepDays?: number;
  onRefresh?: (source?: string) => Promise<void>;
}

const oldLine = (count: number, days: number | undefined, shown: boolean): string =>
  `${count} ${count === 1 ? 'refusal' : 'refusals'} older than ${days === undefined ? 'the kept days' : `${days} ${days === 1 ? 'day' : 'days'}`} ${shown ? 'shown' : 'hidden'}`;

const NO_SETS: readonly AllowSetItem[] = [];
// DataTable shows the chevron of a row (and opens `renderNode`) only when `expansion` is set: the node is not read, the open row is built by `renderNode`, for every row.
const EXPANSION = { $type: 'SetEntries' } as const;

export function RequestsTable({ selfUuid, held, allow, refused, sets = NO_SETS, saferMode = false, machineFilter, reachability, emptyMessage = 'Nothing is waiting.', initialState = 'waiting', onRefresh, badge, refusedKeepDays }: RequestsTableProps) {
  const c = useRequestsTable({ selfUuid, held, allow, refused, sets, initialState, saferMode, onRefresh, badge });
  const narrow = useNarrowWindow();
  const refusedKeys =new Set(refused.flatMap((g) => g.rows.map((r) => refusedKey(g.machine.uuid, r))));
  const emptyText = emptyTableText({ rows: c.rows.length, hiddenCount: c.hiddenCount, stateFilter: c.s.stateFilter, query: c.s.query, shown: c.shown.length, emptyMessage });

  // MACH-329: requests carrying a sample actor (data scenario) are marked as samples. Their clicks stop here (they open the Allow look-alike): they never reach the daemon.
  const rows = withActorSamples(c.shown);
  const [asking, setAsking] = useState<TableRow[] | null>(null);

  const onAction = (action: string, row: TableRow) => (row.sample === undefined ? c.a.onAction(action, row) : setAsking([row]));

  return (
    <VerticalStack gap="gap-3">
      {c.s.result !== null && (c.s.result.details !== undefined ? <DetailedNotice variant={c.s.result.tone} label={c.s.result.text} details={c.s.result.details.join('\n')} /> : <Notice variant={c.s.result.tone} label={c.s.result.text} />)}
      {c.s.dismissError !== null && <Notice variant="danger" label={c.s.dismissError} />}
      {c.hiddenStore.problem !== undefined && <Notice variant="warning" label={`Hidden requests: ${c.hiddenStore.problem}`} />}
      {c.lifetime.problem !== undefined && <Notice variant="warning" label={`Allow lifetime: ${c.lifetime.problem}`} />}
      {c.s.stateFilterProblem !== undefined && <Notice variant="warning" label={`Status filter: ${c.s.stateFilterProblem}`} />}
      <DataTable<TableRow>
        rows={rows}
        columns={requestsTableColumns(c, reachability, rows, onAction, narrow)}
        rowKey="rowId"
        emptyMessage={emptyText}
        selectable
        selectableCondition="selectable"
        notSelectableReason={NOT_SELECTABLE_REASON}
        notSelectableReasonField="whyNot"
        batchActions={[
          { label: 'Allow', action: 'allow', variant: 'primary', options: [...BATCH_LIFETIME_OPTIONS], moreOptions: [...BATCH_LIFETIME_MORE_OPTIONS], mode: 'some', keepSelection: true, appliesTo: 'allowable', disabledReason: BAR_ALLOW_OFF },
          { label: 'Deny', action: 'deny', variant: 'danger-outline', mode: 'some', keepSelection: true, appliesTo: 'denyable', disabledReason: BAR_DENY_OFF },
        ]}
        onBatchAction={(action, list, info) => {
          const real = list.filter((r) => r.sample === undefined);
          if (real.length > 0) {
            c.a.onBatchAction(action, real, info);
          } else if (action === 'allow') {
            setAsking(list);
          }
        }}
        onAction={onAction}
        sortCol="asked"
        sortDir="desc"
        // The standard chevron of every row (single, refused, reported, set): its open row is the facts of the row, the entries of a set below them.
        expansion={EXPANSION}
        // Several rows can be open at once (compare two requests, keep a set open while reading another).
        expansionMode="multiple"
        renderNode={(_node, ctx) => {
          const row = ctx['row'] as TableRow;
          return row.sample !== undefined ? <ActorDetails row={row} /> : <RequestRowDetails row={row} c={c} reachability={reachability} />;
        }}
        filtersTop={<RequestsTableFilters c={c} machineFilter={machineFilter} />}
      />
      {c.oldCount > 0 && (
        <HorizontalStack gap="gap-2">
          <Text size="sm" tone="muted" text={oldLine(c.oldCount, refusedKeepDays, c.showOld)} />
          <ButtonAction
            label={c.showOld ? 'Hide older' : 'Show older'}
            variant="secondary"
            size="xs"
            onClick={() => {
              // Refused rows are behind the Refused chip: showing them under "waiting" would show nothing.
              if (!c.showOld && c.s.stateFilter === 'waiting') {
                c.s.setStateFilter('refused');
              }
              c.setShowOld(!c.showOld);
            }}
          />
        </HorizontalStack>
      )}
      {asking !== null && <ActorAllow rows={asking} onClose={() => setAsking(null)} lifetimeId={c.lifetime.id} />}
      <RequestsDenyCard c={c} />
      <RequestsAllowDialogs c={c} saferMode={saferMode} refusedKeys={refusedKeys} />
    </VerticalStack>
  );
}
