import { useEffect, useMemo, useState } from 'react';
import { useTickingClock } from '@wadeck-app/dsl-ui';
import { hiddenTotal } from '../lib/hiddenRequests.js';
import { buildRows, forgetConfirmedAllowed, refusedKey, type Capability, type RefusedGroup, type TableRow } from '../lib/requestsTableRows.js';
import { filterEntries } from '../lib/requestsTable.js';
import type { AllowSetItem } from './requestRows.js';
import type { HeldRequestRow } from './requestRows.js';
import type { HiddenRequests } from './useHiddenRequests.js';
import type { RequestsTableState } from './useRequestsTableState.js';
import type { ProgressEntry } from './useAllowProgress.js';
import type { SetTicks } from './useSetTicks.js';

export interface RowsHookInput {
  held: HeldRequestRow[];
  refused: RefusedGroup[];
  sets: readonly AllowSetItem[];
  allow: Capability | undefined;
  entries: Record<string, ProgressEntry<HeldRequestRow>>;
  hiddenStore: HiddenRequests;
  state: RequestsTableState;
  /** The ticks of the sets: a set with nothing ticked is not allowable. */
  setTicks: SetTicks;
  /** Every machine's lists, whatever the machine filter (see `RequestsTableProps.badge`): the figure of the side menu is the number of rows they make. Absent: no figure. */
  badge?: BadgeSources | undefined;
}

/** The lists of EVERY machine the page lists (no machine filter), the source of the figure next to "Requests" in the side menu. */
export interface BadgeSources {
  held: HeldRequestRow[];
  refused: RefusedGroup[];
  sets: readonly AllowSetItem[];
}

/** The rows of the table: the clock that makes the countdowns move, the rows of every source, the ones the filters keep, and how many refused rows are hidden. */
export function useRequestsRows({ held, refused, sets, allow, entries, hiddenStore, state, setTicks, badge }: RowsHookInput) {
  // The seconds left of every row are those of the moment the rows arrived: a new list (a refresh) starts the count again.
  const fetchedAt = useMemo(() => Date.now(), [held]);
  const ticking = held.length > 0 || sets.length > 0 || refused.some((g) => g.rows.length > 0);
  const now = useTickingClock({ active: ticking, intervalMs: 1000 });

  // A list that no longer carries an allowed refused row confirms the machine caught up: forget it, so the same command refused again shows again (every machine's lists when known: the machine filter must not forget).
  const listedKeys = useMemo(() => new Set((badge?.refused ?? refused).flatMap((g) => g.rows.map((r) => refusedKey(g.machine.uuid, r)))), [badge, refused]);
  const { setAllowedRefused } = state;
  useEffect(() => {
    setAllowedRefused((prev) => forgetConfirmedAllowed(prev, listedKeys));
  }, [listedKeys, setAllowedRefused]);

  const elapsedSince =(from: number): number => Math.max(0, Math.floor((now - from) / 1000));
  const orphans = Object.values(entries).filter((e) => !held.some((r) => r.id === e.row.id)).map((e) => e.row);
  const heldShown = [...held.filter((r) => !state.answered.has(r.id)), ...orphans];

  // Old refusals (decision 212) are listed only on demand and never counted. One whose allow is still to deliver stays: its Retry delivery is work to do.
  const [showOld, setShowOld] = useState(false);
  const isOld = (g: RefusedGroup, r: RefusedGroup['rows'][number]): boolean => r.old === true && state.undelivered[refusedKey(g.machine.uuid, r)] === undefined;
  const keep = (groups: RefusedGroup[], old: boolean): RefusedGroup[] => groups.map((g) => ({ ...g, rows: g.rows.filter((r) => isOld(g, r) === old) }));
  const listed = useMemo(() => (showOld ? refused : keep(refused, false)), [showOld, refused, state.undelivered]);

  const rows = useMemo<TableRow[]>(
    () => buildRows({ held: heldShown, refused: listed, sets, allow, records: entries, hidden: hiddenStore.hidden, allowedRefused: state.allowedRefused, undelivered: state.undelivered, setsAnswered: state.setsAnswered, setsActive: state.setsActive, hasSelection: setTicks.hasSelection, fetchedAt, elapsedSince }),
    // `now` is read through `elapsedSince`: the countdowns follow the clock.
    [heldShown.map((r) => r.id).join('|'), held, listed, sets, entries, allow, hiddenStore.hidden, state.allowedRefused, state.undelivered, state.setsAnswered, state.setsActive, setTicks.version[0], setTicks.version[1], now, fetchedAt],
  );
  // The figure of the "hidden" line: the old rows that would be listed (what the owner hid with Deny or allowed here is not one).
  const oldCount = buildRows({ held: [], refused: keep(refused, true), sets: [], allow, records: entries, hidden: hiddenStore.hidden, allowedRefused: state.allowedRefused, undelivered: state.undelivered, setsAnswered: state.setsAnswered, setsActive: {}, hasSelection: setTicks.hasSelection, fetchedAt, elapsedSince }).length;

  // The figure of the side menu: the rows of the same model (what the owner hid, answered or allowed leaves it at once, a set with nothing left to decide is no row), for every machine.
  const badgeCount = useMemo<number | undefined>(() => {
    if (badge === undefined) {
      return undefined;
    }
    const orphansOfAll = Object.values(entries).filter((e) => !badge.held.some((r) => r.id === e.row.id)).map((e) => e.row);
    const heldOfAll = [...badge.held.filter((r) => !state.answered.has(r.id)), ...orphansOfAll];
    return buildRows({ held: heldOfAll, refused: keep(badge.refused, false), sets: badge.sets, allow, records: entries, hidden: hiddenStore.hidden, allowedRefused: state.allowedRefused, undelivered: state.undelivered, setsAnswered: state.setsAnswered, setsActive: state.setsActive, hasSelection: setTicks.hasSelection, fetchedAt, elapsedSince }).length;
    // `now` is read through `elapsedSince`, which only matters for the countdowns, not for the number of rows.
  }, [badge, entries, allow, hiddenStore.hidden, state.answered, state.allowedRefused, state.undelivered, state.setsAnswered, state.setsActive, setTicks.version[0], setTicks.version[1], fetchedAt]);
  const shown = useMemo(() => filterEntries(rows, { state: state.stateFilter, query: state.query }), [rows, state.stateFilter, state.query]);
  const hiddenCount = hiddenTotal(
    hiddenStore.hidden,
    refused.flatMap((g) => g.rows.map((r) => ({ key: refusedKey(g.machine.uuid, r), lastSeenAt: r.lastSeenAt }))).filter((r) => !state.allowedRefused.has(r.key)),
  );
  return { rows, shown, now, hiddenCount, badgeCount, oldCount, showOld, setShowOld };
}
