import React, { useMemo } from 'react';
import type { BadgeVariant } from '@wadeck-app/dsl-ui';
import { hiddenCount, visibleRows } from '../lib/clearedHistory.js';
import { RequestsHistoryFold } from './RequestsHistoryFold.js';
import { useClearedHistory } from './useClearedHistory.js';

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

const EMPTY_HISTORY: HistoryRow[] = [];

/**
 * The audit log of THIS machine, under the requests. Under a peer filter it would read as that peer's history, so it is not shown (`show` is false: the Machine filter says which
 * machine the page is about). "Clear history" is a view filter kept in this browser (per machine): the audit log, the Activity page and `machine log` are untouched.
 */
export function RequestsHistory({ history, self, show }: { history: HistoryRow[] | undefined; self: { uuid: string; name: string } | undefined; show: boolean }) {
  const cleared = useClearedHistory(self?.uuid);
  const all = history ?? EMPTY_HISTORY;
  const rows = useMemo(() => visibleRows(all, cleared.before), [all, cleared.before]);
  if (!show || history === undefined) {
    return null;
  }
  const view = { rows, hidden: hiddenCount(all, cleared.before), self, cleared };
  return <RequestsHistoryFold {...view} />;
}
