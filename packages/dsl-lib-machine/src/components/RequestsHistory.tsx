import React, { useMemo } from 'react';
import { Badge, type BadgeVariant, ButtonAction, ButtonLink, Collapsible, DataTable, HorizontalStack, Notice, Tooltip, VerticalStack, type TableColumn } from '@wadeck-app/dsl-ui';
import { hiddenCount, visibleRows } from '../lib/clearedHistory.js';
import { BlockTitle } from './forks/BlockTitle.js';
import { LabelledStack } from './forks/LabelledStack.js';
import { TextRun } from './forks/TextRun.js';
import { useClearedHistory } from './useClearedHistory.js';
import type { RequestsLayout } from './useRequestsLayout.js';

/** One entry of the audit log of THIS machine (`$sources.requests.history`, newest first). */
export type HistoryRow = {
  /** Epoch seconds of the entry: what "Clear history" compares with. */
  at: number;
  whenText: string;
  peerText: string;
  kind: string;
  /** The tooltip of the Kind badge: what this kind of entry is. */
  kindTitle?: string;
  /** The variant of the Kind badge when the entry says it (an outcome); else the one of its kind. */
  kindTone?: BadgeVariant;
  text: string;
  /** The tooltip of the What cell: the raw event name of the log (the cell says it in words). */
  textTitle?: string;
  unverified?: boolean;
};
type HistoryTableRow = HistoryRow & { rowId: string };

const EMPTY_HISTORY: HistoryRow[] = [];
const KIND_VARIANT: Record<string, BadgeVariant> = { run: 'info', refused: 'warning', session: 'default', document: 'default' };
const HISTORY_COLUMNS: Array<TableColumn<HistoryTableRow>> = [
  { key: 'whenText', label: 'When', nowrap: true, render: (r) => r.whenText },
  { key: 'peerText', label: 'From', nowrap: true, render: (r) => r.peerText },
  // The kind is one of a fixed list: a badge (never bare text), the variant of the entry or of its kind, an unknown kind shown as it is.
  { key: 'kind', label: 'Kind', nowrap: true, render: (r) => <Badge label={r.kind} variant={r.kindTone ?? KIND_VARIANT[r.kind] ?? 'default'} tone="subtle" {...(r.kindTitle !== undefined ? { title: r.kindTitle } : {})} /> },
  // A sentence (what happened): it wraps between words, never inside one.
  { key: 'text', label: 'What', wrap: 'words', render: (r) => (r.textTitle === undefined ? r.text : <Tooltip content={r.textTitle}><TextRun text={r.text} /></Tooltip>) },
];
// Layout B: no Kind column (it stays on the Activity page, with its Badge and tooltip).
const HISTORY_COLUMNS_B = HISTORY_COLUMNS.filter((c) => c.key !== 'kind');
/** Rows of the "Recent activity" fold of layout B; the whole log is on the Activity page. */
const HISTORY_B_ROWS = 5;
const ACTIVITY_ROUTE = '/modules/machine/activity';

interface HistoryViewProps {
  rows: HistoryRow[];
  hidden: number;
  self: { uuid: string; name: string } | undefined;
  cleared: ReturnType<typeof useClearedHistory>;
}

// Layout B: the same audit log behind a closed fold, the 5 newest rows without the Kind column (it stays on the Activity page), only when there is something to show.
function HistoryFold({ rows, hidden, self, cleared }: HistoryViewProps) {
  return (
    <>
      {cleared.problem !== undefined && <Notice variant="warning" label={`History view: ${cleared.problem}`} />}
      {rows.length > 0 && (
        <Collapsible title={`Recent activity (${rows.length})`}>
          <VerticalStack gap="gap-2">
            <HorizontalStack wrap align="items-center" justify="justify-between" gap="gap-2">
              <ButtonLink to={ACTIVITY_ROUTE} label="All in Activity" variant="link" />
              {self !== undefined && <ButtonAction label="Clear history" variant="secondary" size="sm" onClick={() => cleared.set((rows[0] as HistoryRow).at)} />}
            </HorizontalStack>
            <DataTable<HistoryTableRow> rows={rows.slice(0, HISTORY_B_ROWS).map((h, i) => ({ ...h, rowId: String(i) }))} columns={HISTORY_COLUMNS_B} rowKey="rowId" emptyMessage="No entry in the audit log" />
          </VerticalStack>
        </Collapsible>
      )}
      {hidden > 0 && (
        <HorizontalStack>
          <ButtonAction label={`Show cleared (${hidden})`} variant="ghost" size="sm" onClick={() => cleared.set(null)} />
        </HorizontalStack>
      )}
    </>
  );
}

// Layout A: the whole log as a table with its Kind column.
function HistoryTable({ rows, hidden, self, cleared }: HistoryViewProps) {
  return (
    <VerticalStack gap="gap-2">
      <LabelledStack direction="row" wrap align="center" gapX="3" gapY="1">
        <BlockTitle title="History of this machine" />
        {self !== undefined && rows.length > 0 && <ButtonAction label="Clear history" variant="secondary" size="sm" onClick={() => cleared.set((rows[0] as HistoryRow).at)} />}
        {hidden > 0 && <ButtonAction label={`Show cleared (${hidden})`} variant="ghost" size="sm" onClick={() => cleared.set(null)} />}
      </LabelledStack>
      {cleared.problem !== undefined && <Notice variant="warning" label={`History view: ${cleared.problem}`} />}
      <DataTable<HistoryTableRow>
        rows={rows.map((h, i) => ({ ...h, rowId: String(i) }))}
        columns={HISTORY_COLUMNS}
        rowKey="rowId"
        emptyMessage={hidden > 0 ? `History cleared: ${hidden} ${hidden === 1 ? 'entry' : 'entries'} hidden. The audit log is untouched.` : 'No entry in the audit log'}
      />
    </VerticalStack>
  );
}

/**
 * The audit log of THIS machine, under the requests. Under a peer filter it would read as that peer's history, so it is not shown (`show` is false: the Machine filter says which
 * machine the page is about). "Clear history" is a view filter kept in this browser (per machine): the audit log, the Activity page and `machine log` are untouched.
 */
export function RequestsHistory({ history, self, layout, show }: { history: HistoryRow[] | undefined; self: { uuid: string; name: string } | undefined; layout: RequestsLayout; show: boolean }) {
  const cleared = useClearedHistory(self?.uuid);
  const all = history ?? EMPTY_HISTORY;
  const rows = useMemo(() => visibleRows(all, cleared.before), [all, cleared.before]);
  if (!show || history === undefined) return null;
  const view = { rows, hidden: hiddenCount(all, cleared.before), self, cleared };
  return layout === 'B' ? <HistoryFold {...view} /> : <HistoryTable {...view} />;
}
