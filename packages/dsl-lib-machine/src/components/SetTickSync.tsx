import { useEffect, useRef } from 'react';
import { useDataTableSelection } from '@wadeck-app/dsl-ui';
import type { TickState } from '../lib/setTickState.js';
import type { RequestsTableController } from './useRequestsTable.js';

// MACH-232: the box of a set ROW (the DataTable's own selection) and the ticks INSIDE the set are one thing. Ticking the row ticks every entry and every alias, unticking clears them
// (the select-all box of the table does the same for every set: it only selects rows); and when the owner ticks the last missing child, or clears the last ticked one, the row follows.
// The DataTable owns the selection and has no half-ticked row box: the partial state is said by the line "n of m ticked" on the row and by the indeterminate "Whole set" box of the open row.
// Nothing happens at load: a set opens with the ticks the page proposes and its row unselected.

export function SetTickSync({ c }: { c: RequestsTableController }) {
  const selection = useDataTableSelection();
  const selectedIds = selection?.selectedIds;
  const toggleRow = selection?.toggleRow;
  const wasSelected = useRef<ReadonlySet<string>>(new Set());
  const lastState = useRef<Record<string, TickState['state']>>({});
  const sets = c.rows.flatMap((r) => (r.src.kind === 'set' && !r.src.answered && r.src.item.canAllow ? [{ id: r.rowId, item: r.src.item }] : []));

  // The row box changed: pass it down to the children.
  useEffect(() => {
    if (selectedIds === undefined) {
      return;
    }
    const now = new Set(selectedIds);
    for (const s of sets) {
      const was = wasSelected.current.has(s.id);
      const is = now.has(s.id);
      if (!was && is) {
        c.setTicks.tickAll(s.item.set);
      }
      if (was && !is) {
        c.setTicks.untickAll(s.item.set);
      }
    }
    wasSelected.current = now;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedIds]);

  // The children changed to all or to none: the row box follows (only a CHANGE counts, never the state at load).
  useEffect(() => {
    if (selectedIds === undefined || toggleRow === undefined) {
      return;
    }
    for (const s of sets) {
      const state = c.setTicks.stateOf(s.item).state;
      const before = lastState.current[s.id];
      lastState.current[s.id] = state;
      if (before === undefined || before === state) {
        continue;
      }
      const selected = selectedIds.includes(s.id);
      if (state === 'all' && !selected) {
        wasSelected.current = new Set([...wasSelected.current, s.id]);
        toggleRow(s.id);
      }
      if (state === 'none' && selected) {
        wasSelected.current = new Set([...wasSelected.current].filter((id) => id !== s.id));
        toggleRow(s.id);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c.setTicks.version]);

  return null;
}
