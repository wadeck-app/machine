import React, { useEffect } from 'react';
import { ButtonAction, FilterChips, SearchBar, useDataTableSelection } from '@wadeck-app/dsl-ui';
import type { StateFilter } from '../lib/requestsTable.js';
import { AllowLifetimeSelect } from './AllowLifetimeSelect.js';
import { LabelledStack } from './forks/LabelledStack.js';
import type { RequestsTableController } from './useRequestsTable.js';

const STATE_OPTIONS = [
  { value: 'all', label: 'All' },
  { value: 'waiting', label: 'Waiting now' },
  { value: 'refused', label: 'Refused' },
];

// Gives the page the way to clear the selection of the table (the batch Allow clears it once signed): only the table's own context knows it.
function SelectionHandle({ onReady }: { onReady: (clear: () => void) => void }) {
  const selection = useDataTableSelection();
  const clear = selection?.clearSelection;
  useEffect(() => {
    if (clear !== undefined) onReady(clear);
  }, [clear, onReady]);
  return null;
}

/** The row of filters above the table: the machine filter of the page, the state chips, the search, Show hidden, and the lifetime "Allow for". */
export function RequestsTableFilters({ c, machineFilter }: { c: RequestsTableController; machineFilter: React.ReactNode }) {
  return (
    <LabelledStack direction="row" wrap align="center" gapX="4" gapY="2" inset>
      {machineFilter}
      <FilterChips bind="state" mode="single" options={STATE_OPTIONS} value={[c.s.stateFilter]} onChange={(v) => c.s.setStateFilter((v[0] ?? 'all') as StateFilter)} />
      <SearchBar size="sm" value={c.s.query} onChange={c.s.setQuery} debounceMs={0} placeholder="Search commands" ariaLabel="Search commands" />
      {c.hiddenCount > 0 && <ButtonAction label={`Show hidden (${c.hiddenCount})`} variant="ghost" size="sm" onClick={c.hiddenStore.restore} />}
      {c.rows.some((r) => r.canAllow) && <AllowLifetimeSelect value={c.lifetime.id} onChange={c.lifetime.choose} />}
      <SelectionHandle onReady={(clear) => (c.s.clearSelection.current = clear)} />
    </LabelledStack>
  );
}
