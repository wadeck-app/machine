import { useRef } from 'react';
import { shellAllowApi, type AllowApi } from '../lib/allowFlow.js';
import type { Capability, RefusedGroup } from '../lib/requestsTableRows.js';
import type { StateFilter } from '../lib/requestsTable.js';
import type { AllowSetItem } from './requestRows.js';
import type { HeldRequestRow } from './requestRows.js';
import { useAllowLifetime } from './useAllowLifetime.js';
import { useAllowProgress } from './useAllowProgress.js';
import { useHiddenRequests } from './useHiddenRequests.js';
import { useRequestsRows, type BadgeSources } from './useRequestsRows.js';
import { useEntryIndicator } from '@wadeck-app/app-core-sdk/indicators';
import { useRequestsTableActions } from './useRequestsTableActions.js';
import { useRequestsTableState } from './useRequestsTableState.js';
import { useSetTicks } from './useSetTicks.js';

export interface RequestsTableInput {
  selfUuid: string | undefined;
  held: HeldRequestRow[];
  allow: Capability | undefined;
  refused: RefusedGroup[];
  sets: readonly AllowSetItem[];
  initialState: StateFilter;
  saferMode?: boolean;
  onRefresh: ((source?: string) => Promise<void>) | undefined;
  /** Every machine's lists, for the figure of the side menu (see `RequestsTableProps.badge`). */
  badge?: BadgeSources | undefined;
}

/** Everything the Requests table and its pieces share: the daemon api, the Allow progress, the hidden requests, the lifetime, the state, the rows and the actions. */
export function useRequestsTable({ selfUuid, held, allow, refused, sets, initialState, saferMode = false, onRefresh, badge }: RequestsTableInput) {
  const apiRef = useRef<AllowApi | null>(null);
  apiRef.current ??= shellAllowApi();
  const api = apiRef.current;
  const progress = useAllowProgress<HeldRequestRow>(api);
  const hiddenStore = useHiddenRequests(selfUuid);
  const lifetime = useAllowLifetime();
  const state = useRequestsTableState(initialState);
  const setTicks = useSetTicks();
  const table = useRequestsRows({ held, refused, sets, allow, entries: progress.entries, hiddenStore, state, setTicks, badge });
  // The figure next to "Requests" in the side menu is the number of rows of this table for every machine (whatever the machine filter). No lists (a source failed): no figure, the shell keeps the count of the local route. When the page goes away the figure is cleared.
  useEntryIndicator('machine/requests', table.badgeCount === undefined ? undefined : { count: table.badgeCount });
  const actions = useRequestsTableActions({ api, state, progress, hiddenStore, allow, onRefresh, setTicks, lifetimeId: lifetime.id, saferMode });
  return { api, progress, hiddenStore, lifetime, s: state, a: actions, setTicks, allow, onRefresh, ...table };
}

export type RequestsTableController = ReturnType<typeof useRequestsTable>;
