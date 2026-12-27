import { useEffect } from 'react';
import { deliveryNotice, noticeRecipientsText, prunedMore, prunedText, type AllowApi, type AllowResult } from '../lib/allowFlow.js';
import { dismissFailureMessage, dismissNotice } from '../lib/dismissNotice.js';
import { adminKeyHolder } from '../lib/adminKeyHolder.js';
import { ALLOW_LIFETIME_OPTIONS, rowAllowFlags } from '../lib/allowLifetimePref.js';
import { choiceOfBatchOption } from '../lib/lifetimeChoice.js';
import { rowProgressOf, toastText } from '../lib/rowProgress.js';
import { refusedKey, type Capability, type RefusedGroup, type TableRow } from '../lib/requestsTableRows.js';
import { batchItemsOf, setsDoneResult } from '../lib/requestsTableText.js';
import type { BatchAllowItem, BatchSetOutcome } from './BatchAllowDialog.js';
import type { AllowSetItem, HeldRequestRow } from './requestRows.js';
import type { PendingRequestRow } from './requestRows.js';
import type { AllowProgressState } from './useAllowProgress.js';
import type { HiddenRequests } from './useHiddenRequests.js';
import { signedBannerText } from '../lib/allowSetText.js';
import { useExtensionReady } from './useExtensionReady.js';
import { useRequestsDeny } from './useRequestsDeny.js';
import type { RequestsTableState } from './useRequestsTableState.js';
import type { SetTicks } from './useSetTicks.js';

export interface ActionsInput {
  api: AllowApi;
  state: RequestsTableState;
  progress: AllowProgressState<HeldRequestRow>;
  hiddenStore: HiddenRequests;
  allow: Capability | undefined;
  onRefresh: ((source?: string) => Promise<void>) | undefined;
  /** The ticks of the sets: what the Allow of a set row or of the bar signs. */
  setTicks: SetTicks;
  /** The id of the lifetime of the "Allow for" dropdown (the lifetime of the Allow icon of a row). */
  lifetimeId: string;
  /** Safer mode: a flagged lifetime (permanent, 30 days...) needs the dialog even when the key is unlocked. */
  saferMode?: boolean;
}

// A warning about the list of notice recipients, without its "[warn]" tag (the line is a warning already).
const warningOf = (answer: AllowResult): string => noticeRecipientsText(answer).replace(/^ \[warn\] /, '');

/** What the person's clicks and the ends of the Allows do to the table: the rows that leave, the lines that say it, the dialogs that open. */
export function useRequestsTableActions({ api, state: s, progress, hiddenStore, allow, onRefresh, setTicks, lifetimeId, saferMode = false }: ActionsInput) {
  const refresh = () => void onRefresh?.('requests');
  // The extension answers and is paired: Allow on a set goes straight to its window (one click on the page), the defaults being those of the open row (default-ticked entries, once).
  const extensionReady = useExtensionReady();

  // The result of an Allow, said once: a toast of the host (success leaves by itself); without a toast host the same words are a line above the table, never silent.
  const say = (text: string, tone: 'success' | 'info' = 'success') => {
    if (s.toast === null) {
      s.setResult({ tone: 'success', text });
    } else {
      s.toast[tone](text);
    }
  };

  // The row of an Allow that ended leaves the table (the request is no longer held, or was answered): its progress is dropped.
  const leaveRow = (id: string) => {
    progress.dismiss(id);
    s.setAnswered((prev) => new Set(prev).add(id));
    s.setSelected(null);
  };

  // The end of an Allow of a held request, told once: a toast of at most 8 words, and the row leaves (an allowed request is not a request to answer any more). What the toast cannot carry
  // (the notice recipients were not sent, expired entries removed from the policy) is a line above the table, see `allowed`: it is never lost with the row.
  useEffect(() => {
    for (const [id, entry] of Object.entries(progress.entries)) {
      if (s.announced.current.has(id) || rowProgressOf(entry.record, progress.now).kind !== 'done') {
        continue;
      }
      s.announced.current.add(id);
      say(toastText(entry.row.command, entry.record.machineName));
      leaveRow(id);
    }
    // `say` and `leaveRow` only read the latest state through setters.
  }, [progress.entries]);

  // What the toast of the end cannot carry, one line above the table (the row itself leaves): the same line told twice (two requests of one command allowed in a row) shows once.
  const tellAfterAllow = (warning: string, info: string, more: string[]) => {
    if (warning === '' && info === '') {
      return;
    }
    const text = warning !== '' ? warning : info;
    const lines = [...(warning !== '' && info !== '' ? [info] : []), ...more];
    // Several machines of one batch answer one after the other: a warning that is not told yet is ADDED to the one on screen, never replaces it (a signature built on a copy that was not read must stay visible).
    s.setResult((prev) => {
      if (prev !== null && prev.text.includes(text)) {
        return prev;
      }
      const merged = prev !== null && prev.tone === 'warning' && warning !== '' ? `${prev.text.replace(/\.$/, '')}. ${text}` : text;
      return { tone: warning !== '' ? 'warning' : 'success', text: merged, ...(lines.length > 0 ? { details: lines } : {}) };
    });
  };

  const allowed = (row: HeldRequestRow, answer: AllowResult) => {
    // The expired entries the page dropped from the policy are information (nothing to do), the warning is what needs a look: one line, the warning first.
    tellAfterAllow(warningOf(answer), prunedText(answer), prunedMore(answer)?.lines ?? []);
    // The page's own data catches up; the row leaves when its Allow ended.
    refresh();
  };

  const refusedAllowed = (key: string, text: string, tone: 'success' | 'info', extra: { warning: string; info: string }) => {
    s.setAllowedRefused((prev) => new Set(prev).add(key));
    s.setSelectedRefused(null);
    say(text, tone);
    // What the toast cannot carry and the person must read (the notice recipients were not sent, expired entries removed): one line, as before.
    if (extra.warning !== '' || extra.info !== '') {
      s.setResult({ tone: extra.warning !== '' ? 'warning' : 'success', text: [extra.warning, extra.info].filter((t) => t !== '').join(' ') });
    }
    refresh();
  };

  const doneRefused = (row: PendingRequestRow, group: RefusedGroup, answer: AllowResult, entry: string) => {
    const key = refusedKey(group.machine.uuid, row);
    // Signed but the machine cannot be reached: the row stays with its line, Retry delivery and Details (the policy is recorded here, nothing was lost).
    if (answer.delivery === 'offline') {
      s.setUndelivered((prev) => ({ ...prev, [key]: answer }));
      s.setSelectedRefused(null);
      refresh();
      return;
    }
    // The lifetime signed, in the words of the "Allow for" dropdown (the Allow icon of a row signs with it).
    const said = toastText(entry, answer.target.name, ALLOW_LIFETIME_OPTIONS.find((o) => o.value === lifetimeId)?.label ?? lifetimeId);
    const stored = deliveryNotice(answer).tone === 'warning';
    // Stored in the relay inbox: allowed, installed at the next poll of the machine (the cause is in the audit log and on the Activity page).
    refusedAllowed(key, stored ? `${said}, stored on the relay` : said, stored ? 'info' : 'success', { warning: warningOf(answer), info: prunedText(answer) });
  };

  // Dismiss of a notice row (decision 100): local, no passphrase and no PIN; the row leaves notices.json of this machine, never an audit line.
  const alreadyAllowed = async (row: PendingRequestRow, group: RefusedGroup): Promise<void> => {
    if (row.notice !== undefined) {
      try {
        await dismissNotice(api, row.notice);
      } catch (e) {
        s.setDismissError(dismissFailureMessage(e));
        throw e;
      }
      s.setAllowedRefused((prev) => new Set(prev).add(refusedKey(group.machine.uuid, row)));
    }
    refresh();
  };

  // The Dismiss of a notice row: the same local removal as the one of an already allowed command; a failure is said above the table and the row stays.
  const dismissNoticeRow = async (row: PendingRequestRow, group: RefusedGroup): Promise<void> => {
    if (row.notice === undefined) {
      return;
    }
    s.setDismissError(null);
    try {
      await dismissNotice(api, row.notice);
    } catch (e) {
      s.setDismissError(dismissFailureMessage(e));
      return;
    }
    s.setAllowedRefused((prev) => new Set(prev).add(refusedKey(group.machine.uuid, row)));
    refresh();
  };

  // D-set-allow-autosign: the Allow ICON of a set signs at once like the one of a single request: the extension is the confirmation, or the key held in this page (read at the click) when no
  // Safer-mode flag asks for one more look. A locked key without extension keeps the dialog (it asks the passphrase).
  const signsAtOnce = (): boolean => extensionReady || (adminKeyHolder.current() !== null && rowAllowFlags({ saferMode, unlocked: true, lifetimeId }).length === 0);

  const allowMany = (list: TableRow[], optionId?: string, auto: boolean = extensionReady) => {
    const items = batchItemsOf(list, allow);
    const sets = list.flatMap((r) => (r.src.kind === 'set' ? [r.src.item] : []));
    // The lifetime is chosen in the bar: with the extension ready its window is the only confirmation (no "How long?" dialog in between). Without it, the dialog asks the passphrase.
    // The ticks of the open rows at this moment are what the batch signs (the dialog only reads them).
    const selections = Object.fromEntries(sets.map((i) => [i.set.id, setTicks.selectionOf(i)]));
    if (items.length > 0 || sets.length > 0) {
      s.setBatch({ items, sets, selections, ...(optionId !== undefined ? { choice: choiceOfBatchOption(optionId), ...(auto ? { auto: true as const } : {}) } : {}) });
    }
  };

  const clearedFromBatch = () => s.clearSelection.current?.();

  // The sets of a batch Allow are signed (the dialog is gone, the machines have not answered): the rows stay without their actions and ONE line above the table says it (never silent).
  // The single requests of the batch are named too (their own progress shows below); a batch that signed nothing shows no banner.
  const onSetsSigned = (items: readonly AllowSetItem[], singles: readonly BatchAllowItem[] = []) => {
    s.setSetsActive((prev) => ({ ...prev, ...Object.fromEntries(items.map((i) => [i.set.id, i])) }));
    const parts = [
      ...items.map((i) => {
        const sel = setTicks.selectionOf(i);
        return { count: sel.picked.length + sel.signedAliases.length, machine: i.set.machine.name };
      }),
      ...singles.map((i) => ({ count: 1, machine: i.machine.name })),
    ];
    if (parts.length > 0) {
      s.setResult({ tone: 'info', text: signedBannerText(parts) });
    }
  };

  // The sets of a batch Allow once their machines answered: the set leaves the table with one line, a mark that failed is a warning that says the policy IS signed (never silent).
  // A set the machine refused stays, with its ticks and its actions: the owner reads the reason and tries again.
  const onSetsDone = (outcomes: BatchSetOutcome[]) => {
    clearedFromBatch();
    s.setSetsActive((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => !outcomes.some((o) => o.item.set.id === id))));
    s.setSetsAnswered((prev) => new Set([...prev, ...outcomes.filter((o) => o.status === 'posted').map((o) => o.item.set.id)]));
    s.setResult(setsDoneResult(outcomes));
    refresh();
  };

  const denyActions = useRequestsDeny({ api, state: s, hiddenStore, onRefresh });

  const onAction = (action: string, row: TableRow) => {
    const src = row.src;
    if (action === 'allow') {
      // A set: the same as the bar with this row alone, the lifetime of the "Allow for" dropdown (with the extension its window is the only confirmation).
      if (src.kind === 'set') {
        allowMany([row], lifetimeId, signsAtOnce());
      } else if (src.kind === 'held') {
        s.setSelected(src.row);
      } else if (src.kind === 'refused') {
        s.setSelectedRefused({ row: src.row, group: src.group });
      }
    } else if (action === 'deny') {
      denyActions.deny([row]);
    } else if (action === 'dismiss') {
      if (src.kind === 'refused') {
        void dismissNoticeRow(src.row, src.group);
      }
    }
  };

  const onBatchAction = (action: string, list: TableRow[], info?: { skipped: TableRow[]; optionId?: string }) => {
    if (action === 'allow') {
      allowMany(list, info?.optionId);
    } else if (action === 'deny') {
      denyActions.deny(list);
    }
  };

  return { extensionReady, say, refresh, leaveRow, allowed, doneRefused, alreadyAllowed, clearedFromBatch, onSetsDone, onSetsSigned, onAction, onBatchAction, ...denyActions };
}
