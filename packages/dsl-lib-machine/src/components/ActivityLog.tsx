import React from 'react';
import { ButtonAction, CompactSelect, DataTable, HorizontalStack, Notice, RefreshButton, SearchBar, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { DEFAULT_PAGE_SIZE, grouped, PAGE_SIZES, withCurrent, type ActivityRowData } from '../lib/activityQuery.js';
import { COLUMNS } from './ActivityColumns.js';
import { SourceFailureNotice } from './SourceFailureNotice.js';
import { useActivityPage } from './useActivityPage.js';

export type { ActivityPageData, ActivityRowData } from '../lib/activityQuery.js';

export interface ActivityLogProps {
  /** Rows per page when the address does not say (25, 50 or 100; default 25). */
  pageSize?: number;
}

const PERIODS: Array<{ label: string; since: string }> = [
  { label: 'All time', since: '' },
  { label: 'Last hour', since: '1h' },
  { label: 'Last 24 hours', since: '24h' },
  { label: 'Last 7 days', since: '7d' },
  { label: 'Last 30 days', since: '30d' },
];

const DIRECTIONS: Array<{ label: string; value: string }> = [
  { label: 'Sent and received', value: '' },
  { label: 'Sent', value: 'sent' },
  { label: 'Received', value: 'received' },
];

/**
 * The Activity page: every command this machine sent with `machine run` and every command it received, newest first. Filters (direction,
 * machine, outcome, period, a word of the command) and pages cut on the server (a log holds thousands of commands), a column for the result, the
 * exit code (green for 0, red otherwise), the run time of the command and the time it waited for approval. The filters, the page and the page size
 * are in the address, so a page can be shared and reloaded. Read-only: it asks one route of the module and shows what that route says, errors
 * included (they name the fix).
 *
 * @registryCategory composite
 * @registryTags activity log run audit sent received history
 */
export function ActivityLog({ pageSize = DEFAULT_PAGE_SIZE }: ActivityLogProps) {
  const defaultSize = PAGE_SIZES.includes(pageSize) ? pageSize : DEFAULT_PAGE_SIZE;
  const { filters, page, size, data, error, loading, change, refresh, setPage, setSize } = useActivityPage(defaultSize);

  const rows = data?.rows ?? [];
  const pageCount = data?.pageCount ?? page;
  const known = data !== undefined && error === undefined;
  const from = known && data.total > 0 ? (data.page - 1) * data.pageSize + 1 : 0;
  const to = known ? (data.page - 1) * data.pageSize + rows.length : 0;
  const atLast = !known || data.page >= data.pageCount;
  const goTo = (n: number): void => setPage(Math.max(1, n));

  return (
    <VerticalStack as="section" gap="gap-3" ariaLabel="Activity">
      <HorizontalStack wrap align="items-end" gap="gap-3">
        {/* The toolbar selects carry no visible label (CompactSelect names them for a screen reader): each default option says what it filters. */}
        <CompactSelect size="sm" ariaLabel="Direction" tooltip="Direction" value={filters.direction} options={DIRECTIONS} onChange={(v) => change('direction', v)} />
        <CompactSelect size="sm" ariaLabel="Machine" tooltip="Machine" value={filters.machine} options={withCurrent([{ value: '', label: 'All machines' }, ...(data?.machines ?? []).map((m) => ({ value: m, label: m }))], filters.machine)} onChange={(v) => change('machine', v)} />
        <CompactSelect size="sm" ariaLabel="Outcome" tooltip="Outcome" value={filters.outcome} options={withCurrent([{ value: '', label: 'All outcomes' }, ...(data?.outcomes ?? []).map((o) => ({ value: o, label: o }))], filters.outcome)} onChange={(v) => change('outcome', v)} />
        <CompactSelect size="sm" ariaLabel="Period" tooltip="Period" value={filters.since} options={PERIODS.map((p) => ({ value: p.since, label: p.label }))} onChange={(v) => change('since', v)} />
        <SearchBar size="sm" placeholder="Search commands, machines, outcomes" value={filters.text} onChange={(v) => change('text', v.slice(0, 100))} />
        <RefreshButton loading={loading} onClick={refresh} />
      </HorizontalStack>

      {error !== undefined ? <SourceFailureNotice source="activity" error={error} onRefresh={refresh} /> : null}
      {data?.chainText ? <Notice variant="warning" label={data.chainText} /> : null}
      {(data?.notes ?? []).map((note) => (
        <Notice key={note} variant="default" label={note} />
      ))}

      {known ? (
        <Notice variant="default" label={data.total === 0 ? '0 entries' : `${from}-${to} of ${data.totalExact ? '' : 'at least '}${grouped(data.total)}  (${grouped(data.counts.sent)} sent, ${grouped(data.counts.received)} received)`} />
      ) : loading && error === undefined ? (
        <Notice variant="default" label="Loading..." />
      ) : null}

      {known && rows.length === 0 ? <Notice variant="default" label={data.emptyMessage} /> : null}
      {rows.length > 0 ? <DataTable<ActivityRowData> rows={rows} columns={COLUMNS} rowKey="key" /> : null}

      <HorizontalStack as="nav" wrap align="items-center" gap="gap-2" ariaLabel="Pages of the activity" itemSizes={[undefined, undefined, undefined, undefined, undefined, 'end']}>
        <ButtonAction label="First" ariaLabel="First page" variant="secondary" size="xs" disabled={page <= 1} onClick={() => goTo(1)} />
        <ButtonAction label="Previous" ariaLabel="Previous page" variant="secondary" size="xs" disabled={page <= 1} onClick={() => goTo(page - 1)} />
        <Text tone="muted" size="sm" text={known ? `Page ${data.page} of ${grouped(pageCount)}${data.totalExact ? '' : '+'}` : `Page ${page}`} />
        <ButtonAction label="Next" ariaLabel="Next page" variant="secondary" size="xs" disabled={atLast} onClick={() => goTo(page + 1)} />
        <ButtonAction label="Last" ariaLabel="Last page" variant="secondary" size="xs" disabled={atLast || !data?.totalExact} onClick={() => goTo(pageCount)} />
        <HorizontalStack align="items-center" gap="gap-2">
          <Text size="xs" tone="muted" text="Rows per page" />
          <CompactSelect size="sm" ariaLabel="Rows per page" tooltip="Rows per page" value={String(size)} options={(data?.pageSizes ?? PAGE_SIZES).map((n) => ({ value: String(n), label: String(n) }))} onChange={(v) => { setSize(Number(v)); setPage(1); }} />
        </HorizontalStack>
      </HorizontalStack>
    </VerticalStack>
  );
}
