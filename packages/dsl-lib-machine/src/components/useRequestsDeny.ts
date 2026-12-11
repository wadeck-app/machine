import { resolveSet } from '../lib/allowSetFlow.js';
import type { AllowApi } from '../lib/allowFlow.js';
import type { TableRow } from '../lib/requestsTableRows.js';
import { deniedText } from '../lib/requestsTableText.js';
import type { HeldRequestRow } from './HeldRequests.js';
import type { HiddenRequests } from './useHiddenRequests.js';
import type { RequestsTableState } from './useRequestsTableState.js';

export interface DenyInput {
  api: AllowApi;
  state: RequestsTableState;
  hiddenStore: HiddenRequests;
  onRefresh: ((source?: string) => Promise<void>) | undefined;
}

/** Deny of the rows ticked or clicked: a request somebody waits for asks the reason first; a request refused earlier is only hidden (no form, no PIN, nothing sent). */
export function useRequestsDeny({ api, state: s, hiddenStore, onRefresh }: DenyInput) {
  const hide = (list: TableRow[]) => {
    hiddenStore.hide(list.flatMap((r) => (r.src.kind === 'refused' ? [{ key: r.key, lastSeenAt: r.src.row.lastSeenAt }] : [])));
  };

  // Deny of requests somebody waits for: ONE reason for all, one post each, in the order of the table. Refused rows ticked with them are hidden once the callers are answered.
  const sendDeny = async (list: TableRow[], reason: string | undefined): Promise<void> => {
    const waiting = list.flatMap((r) => (r.src.kind === 'held' ? [r.src.row] : []));
    const setRowsToDeny = list.flatMap((r) => (r.src.kind === 'set' ? [r.src.item] : []));
    const done: HeldRequestRow[] = [];
    try {
      for (const r of waiting) {
        await api.post('/deny', { id: r.id, ...(r.machine !== undefined ? { machine: r.machine.uuid } : {}), ...(reason !== undefined ? { reason } : {}) });
        done.push(r);
      }
      // The Deny of a set is the one of its card: the whole set ends, the caller reads it denied with the reason (the PIN was asked by the form).
      for (const item of setRowsToDeny) {
        await resolveSet(api, { id: item.set.id, machineRef: item.machineRef, deny: true, ...(reason !== undefined ? { reason } : {}) }, { pinAsked: true });
        s.setSetsAnswered((prev) => new Set(prev).add(item.set.id));
      }
    } catch (e) {
      // What was answered stays answered: the rows leave, the rest is still there to try again.
      if (done.length > 0) {
        s.setAnswered((prev) => new Set([...prev, ...done.map((r) => r.id)]));
        void onRefresh?.('requests');
        throw new Error(`${done.length} of ${waiting.length} callers were answered before this failed (they left the table): ${(e as Error).message}`);
      }
      throw e;
    }
  };

  const denied = (list: TableRow[], reason: string | undefined) => {
    const waiting = list.flatMap((r) => (r.src.kind === 'held' ? [r.src.row] : []));
    s.setAnswered((prev) => new Set([...prev, ...waiting.map((r) => r.id)]));
    hide(list.filter((r) => r.src.kind === 'refused'));
    s.setDenying(null);
    s.setResult({ tone: 'success', text: deniedText(list, reason) });
    void onRefresh?.('requests');
  };

  const deny = (list: TableRow[]) => {
    const waiting = list.filter((r) => r.src.kind === 'held' || r.src.kind === 'set');
    if (waiting.length === 0) {
      hide(list);
      return;
    }
    s.setDenying(list);
  };

  return { sendDeny, denied, deny };
}
