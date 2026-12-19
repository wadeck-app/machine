import React from 'react';
import { DataTable, Text, type TableColumn } from '@wadeck-app/dsl-ui';
import { NETWORK_RANK, sortNetwork, type NetworkMachine } from '../lib/networkState.js';
import { DetailText, SeenText, StateBadge } from './NetworkBadge.js';
import type { NetworkViewProps } from './NetworkStrip.js';

type Row = { uuid: string; name: string; kind: NetworkMachine['kind']; label: string; seenAt?: number; detail: string; count: number; stateRank: number; seenSort: number; countSort: number };
// The standard chevron of every row opens the detail; the node is not read, `renderNode` builds the open row (as RequestsTable does).
const EXPANSION = { $type: 'SetEntries' } as const;

/** Variant "table": a small standard DataTable above the requests, sortable, the one detail of a machine in its open row. */
export function NetworkTable({ machines, nowMs }: NetworkViewProps) {
  const rows: Row[] = sortNetwork(machines, 'state').map((m) => ({ ...m, stateRank: NETWORK_RANK[m.kind], seenSort: m.seenAt ?? 0, countSort: m.count }));
  const columns: Array<TableColumn<Row>> = [
    { key: 'name', label: 'Machine', nowrap: true, sortable: true, render: (r) => <Text weight="semibold" text={r.name} truncate maxWidth="2xs" /> },
    { key: 'stateRank', label: 'State', nowrap: true, sortable: true, render: (r) => <StateBadge machine={r} /> },
    { key: 'seenSort', label: 'Last seen', nowrap: true, sortable: true, render: (r) => <SeenText machine={r} nowMs={nowMs} dash /> },
    { key: 'countSort', label: 'Requests', nowrap: true, sortable: true, render: (r) => <Text tabular text={String(r.count)} /> },
  ];
  return (
    <DataTable<Row>
      ariaLabel="Other machines"
      rows={rows}
      columns={columns}
      rowKey="uuid"
      emptyMessage="No other machine."
      sortCol="stateRank"
      sortDir="asc"
      expansion={EXPANSION}
      renderNode={(_node, ctx) => <DetailText machine={ctx['row'] as Row} />}
    />
  );
}
