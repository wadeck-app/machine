import React from 'react';
import { Badge, type BadgeVariant, ButtonAction, ButtonLink, Collapsible, DataTable, HorizontalStack, Notice, Tooltip, VerticalStack, type TableColumn, Text } from '@wadeck-app/dsl-ui';
import type { HistoryRow } from './RequestsHistory.js';
import type { useClearedHistory } from './useClearedHistory.js';

type HistoryTableRow = HistoryRow & { rowId: string };

const KIND_VARIANT: Record<string, BadgeVariant> = { run: 'info', refused: 'warning', session: 'default', document: 'default' };
const HISTORY_COLUMNS: Array<TableColumn<HistoryTableRow>> = [
  { key: 'whenText', label: 'When', nowrap: true, render: (r) => r.whenText },
  { key: 'peerText', label: 'From', nowrap: true, render: (r) => r.peerText },
  // The kind is one of a fixed list: a badge (never bare text), the variant of the entry or of its kind, an unknown kind shown as it is.
  { key: 'kind', label: 'Kind', nowrap: true, render: (r) => <Badge label={r.kind} variant={r.kindTone ?? KIND_VARIANT[r.kind] ?? 'default'} tone="subtle" {...(r.kindTitle !== undefined ? { title: r.kindTitle } : {})} /> },
  // A sentence (what happened): it wraps between words, never inside one.
  { key: 'text', label: 'What', wrap: 'words', render: (r) => (r.textTitle === undefined ? r.text : <Tooltip content={r.textTitle}><Text tone="inherit" text={r.text} /></Tooltip>) },
];
// No Kind column (it stays on the Activity page, with its Badge and tooltip).
const HISTORY_COLUMNS_SHORT = HISTORY_COLUMNS.filter((c) => c.key !== 'kind');
/** Rows of the "Recent activity" fold of the page; the whole log is on the Activity page. */
const HISTORY_B_ROWS = 5;
const ACTIVITY_ROUTE = '/modules/machine/activity';

interface HistoryViewProps {
  rows: HistoryRow[];
  hidden: number;
  self: { uuid: string; name: string } | undefined;
  cleared: ReturnType<typeof useClearedHistory>;
}

// The audit log behind a closed fold, the 5 newest rows without the Kind column (it stays on the Activity page), only when there is something to show.
export function RequestsHistoryFold({ rows, hidden, self, cleared }: HistoryViewProps) {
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
            <DataTable<HistoryTableRow> rows={rows.slice(0, HISTORY_B_ROWS).map((h, i) => ({ ...h, rowId: String(i) }))} columns={HISTORY_COLUMNS_SHORT} rowKey="rowId" emptyMessage="No entry in the audit log" />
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
