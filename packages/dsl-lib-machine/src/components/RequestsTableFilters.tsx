import React, { useEffect } from 'react';
import { ButtonAction, FilterChips, SearchBar, useDataTableSelection, HorizontalStack } from '@wadeck-app/dsl-ui';
import type { StateFilter } from '../lib/requestsTable.js';
import { SetTickSync } from './SetTickSync.js';
import { AllowLifetimeSelect } from './AllowLifetimeSelect.js';
import type { RequestsTableController } from './useRequestsTable.js';

type ItemSize = NonNullable<React.ComponentProps<typeof HorizontalStack>['itemSizes']>[number];

const STATE_OPTIONS = [
  { value: 'all', label: 'All' },
  { value: 'waiting', label: 'Waiting' },
  { value: 'refused', label: 'Refused' },
];

// Gives the page the way to clear the selection of the table (the batch Allow clears it once signed): only the table's own context knows it.
function SelectionHandle({ onReady }: { onReady: (clear: () => void) => void }) {
  const selection = useDataTableSelection();
  const clear = selection?.clearSelection;
  useEffect(() => {
    if (clear !== undefined) {
      onReady(clear);
    }
  }, [clear, onReady]);
  return null;
}

/** The row of filters above the table: the machine filter of the page, the state chips, the search, Show hidden, and the lifetime "Allow for". */
export function RequestsTableFilters({ c, machineFilter }: { c: RequestsTableController; machineFilter: React.ReactNode }) {
  // The children and their sizes are built together, from what is really drawn (a node that is null or false is no child): the row sizes its children by position.
  const parts: Array<[React.ReactNode, ItemSize | undefined]> = [
    [machineFilter, undefined],
    [<FilterChips key="chips" bind="state" mode="single" options={STATE_OPTIONS} value={[c.s.stateFilter]} onChange={(v) => c.s.setStateFilter((v[0] ?? 'all') as StateFilter)} />, undefined],
    [c.hiddenCount > 0 && <ButtonAction key="hidden" label={`Show hidden (${c.hiddenCount})`} variant="ghost" size="sm" onClick={c.hiddenStore.restore} />, undefined],
    // The search and the lifetime "Allow for" sit at the END of the row, next to the Actions column they act on (the filters stay on the left). 'end' pushes itself and the next children:
    // the search first, then the lifetime, which is also their keyboard order (search, duration, then the rows).
    [<SearchBar key="search" size="sm" value={c.s.query} onChange={c.s.setQuery} debounceMs={0} placeholder="Search commands" ariaLabel="Search commands" />, 'end'],
    [c.rows.some((r) => r.canAllow) && <AllowLifetimeSelect key="lifetime" value={c.lifetime.id} onChange={c.lifetime.choose} />, undefined],
    [<SetTickSync key="set-ticks" c={c} />, undefined],
    [<SelectionHandle key="handle" onReady={(clear) => (c.s.clearSelection.current = clear)} />, undefined],
  ];
  const children = parts.flatMap(([node, size]) => React.Children.toArray(node).map((child) => ({ child, size })));
  return (
    <HorizontalStack wrap align="items-center" gapX="gap-4" gapY="gap-2" paddingX="md" paddingY="sm" itemSizes={children.map((p) => p.size)}>
      {children.map((p) => p.child)}
    </HorizontalStack>
  );
}
