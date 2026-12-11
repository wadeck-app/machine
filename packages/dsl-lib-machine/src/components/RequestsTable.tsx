import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { DomSlot, SlotPortal, useSlotElements } from './forks/DomSlot.js';
import { LabelledStack } from './forks/LabelledStack.js';
import { TextRun } from './forks/TextRun.js';
import { Badge, ButtonAction, Card, ColumnHelpers, DataTable, FilterChips, Icon, KeyValueList, Notice, SearchBar, type TableColumn, Text, ToastContext, Tooltip, useDataTableSelection, VerticalStack } from '@wadeck-app/dsl-ui';
import { expansionItems, type ExpansionFacts } from '../lib/requestExpansion.js';
import { askedCell, filterEntries, MAX_INLINE_BADGES, STATE_LABEL, timesCaption, typeBadge, typeText, type RequestEntry, type StateFilter } from '../lib/requestsTable.js';
import { hiddenKey, hiddenTotal, isHiddenRequest } from '../lib/hiddenRequests.js';
import { deliveryNotice, noticeRecipientsText, prunedMore, prunedText, shellAllowApi, type AllowApi, type AllowResult } from '../lib/allowFlow.js';
import { dismissFailureMessage, dismissNotice } from '../lib/dismissNotice.js';
import { entryTextOf } from '../lib/genericAllow.js';
import type { AllowSetItem } from './AllowSets.js';
import { AllowSetCard } from './AllowSetCard.js';
import { AllowLifetimeSelect } from './AllowLifetimeSelect.js';
import { RowAllow } from './RowAllow.js';
import { useAllowLifetime } from './useAllowLifetime.js';
import { BATCH_LIFETIME_MORE_OPTIONS, BATCH_LIFETIME_OPTIONS, choiceOfBatchOption, type LifetimeChoice } from '../lib/lifetimeChoice.js';
import { BatchAllowDialog, type BatchAllowItem, type BatchSetOutcome } from './BatchAllowDialog.js';
import { resolveSet } from '../lib/allowSetFlow.js';
import { CommandCell } from './CommandCell.js';
import { DenyForm, NO_REASON_TEXT } from './DenyForm.js';
import { HeldStatusRow } from './HeldStatusRow.js';
import type { HeldRequestRow } from './HeldRequests.js';
import { MachineName } from './MachineName.js';
import type { PendingRequestRow } from './AllowRequestsTable.js';
import { DetailedNotice } from './DetailedNotice.js';
import { RowDeliveryNotice } from './RowDeliveryNotice.js';
import { rowProgressOf, toastText, type RowProgress } from '../lib/rowProgress.js';
import { StdinBadge } from './StdinBadge.js';
import { useAllowProgress } from './useAllowProgress.js';
import { useHiddenRequests } from './useHiddenRequests.js';

// The ONE table of the Requests page (variant B of the A/B test `requests-layout`): the held, the answered and the refused requests of every machine the page lists, and the sets of
// commands, as rows of the standard DataTable of dsl-ui. Its own features do the rest: row selection and the batch actions bar (Allow, Deny), sorting (Asked, newest first), the expansion of
// a set row (its entries), the row actions column, the filters slot (FilterChips, SearchBar, the lifetime "Allow for"). Allow of ONE request acts at once with the lifetime of that dropdown (the key held in the page signs,
// else the compact passphrase form of the panel below the table); Allow of several is the confirmation dialog of the page (lifetime, passphrase or the key held in the page, one signature per batch); Deny of a request somebody waits for answers the caller (an optional reason, once for the batch); Deny of a request refused earlier
// only hides the row (a view filter kept in this browser: nothing is signed, nothing is sent).

type Capability = { available: boolean; machine: { uuid: string; name: string }; note: string };

/** The requests refused on ONE machine (nobody waits): the machine, whether Allow is offered for it, and the rows. */
export interface RefusedGroup {
  machine: { uuid: string; name: string };
  allow: Capability;
  rows: PendingRequestRow[];
}

export interface RequestsTableProps {
  /** This machine: the hidden rows are kept per machine of the page. */
  selfUuid: string | undefined;
  /** The requests held right now, of every machine the page lists (this machine's own, the pulled ones, the reported ones). */
  held: HeldRequestRow[];
  /** Whether Allow is offered for THIS machine. */
  allow?: Capability;
  /** The requests refused earlier, one group per machine. */
  refused: RefusedGroup[];
  /** The sets of commands that callers asked for in one request, with the machine that holds each. */
  sets?: readonly AllowSetItem[];
  /** Safer mode: a flagged lifetime of a set needs a second click. */
  saferMode?: boolean;
  /** The control of the machine filter (the page owns it): drawn first in the row of filters. */
  machineFilter?: React.ReactNode;
  /** Whether each other machine is reachable directly now, by uuid: a badge next to the machine a request is held on, only when the channel is not direct. */
  reachability?: Record<string, { state: string; text: string }>;
  /** Said when the page has no request at all. */
  emptyMessage?: string;
  /** The state chip selected when the page opens: what waits (default); the others are history behind the Refused chip. Tests that need every row pass 'all'. */
  initialState?: StateFilter;
  onRefresh?: (source?: string) => Promise<void>;
}

const NO_SETS: readonly AllowSetItem[] = [];
const URGENT_SECONDS = 30;
const STATE_OPTIONS = [
  { value: 'all', label: 'All' },
  { value: 'waiting', label: 'Waiting now' },
  { value: 'refused', label: 'Refused' },
];
// DataTable shows the chevron of a row (and opens `renderNode`) only when `expansion` is set: the node is not read, the open row is built by `renderNode`, for every row.
const EXPANSION = { $type: 'SetEntries' } as const;

type Src =
  | { kind: 'held'; row: HeldRequestRow; target: { uuid: string; name: string } | undefined; left: number; answered: boolean }
  | { kind: 'refused'; row: PendingRequestRow; group: RefusedGroup }
  | { kind: 'set'; item: AllowSetItem; left: number; answered: boolean };

type TableRow = RequestEntry & {
  rowId: string;
  /** Sort keys: what a click on State and on Asked orders by. */
  asked: number;
  stateRank: number;
  typeLabel: string;
  expired: boolean;
  /** Fields the actions column reads (`condition`, `enabledWhen`). */
  showAllow: boolean;
  showReview: boolean;
  showDeny: boolean;
  allowable: boolean;
  /** A set only: the entries can be reviewed and ticked (Review). */
  reviewable?: boolean;
  denyable: boolean;
  isSet: boolean;
  src: Src;
};

// Short on purpose (a narrow column): whole minutes while there are many, seconds only in the last minute.
const leftText = (seconds: number): string => (seconds <= 0 ? 'expired' : seconds >= 3600 ? `${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} min left` : seconds >= 60 ? `${Math.floor(seconds / 60)} min left` : `${seconds} s left`);

function SelectionHandle({ onReady }: { onReady: (clear: () => void) => void }) {
  const selection = useDataTableSelection();
  const clear = selection?.clearSelection;
  useEffect(() => {
    if (clear !== undefined) onReady(clear);
  }, [clear, onReady]);
  return null;
}

const refusedKey = (machineUuid: string, r: PendingRequestRow): string => hiddenKey({ machine: machineUuid, peer: r.peer, shell: r.shell, command: r.command });
const REFUSED_ID = 'refused\u0000';
// What the Refused badge means, in one sentence: nobody waits on these, Allow only changes the list for the next call.
const REFUSED_HINT = 'Tried to run, not in the allowed list. Nobody waits. Allow adds it for next time.';

export function RequestsTable({ selfUuid, held, allow, refused, sets = NO_SETS, saferMode = false, machineFilter, reachability, emptyMessage = 'Nothing is waiting.', initialState = 'waiting', onRefresh }: RequestsTableProps) {
  const api = useRef<AllowApi | null>(null);
  api.current ??= shellAllowApi();
  const progress = useAllowProgress<HeldRequestRow>(api.current);
  const hiddenStore = useHiddenRequests(selfUuid);
  const lifetime = useAllowLifetime();
  // What waits first: a refused request is history (its caller is meant to ask properly and wait), kept behind the Refused chip.
  const [stateFilter, setStateFilter] = useState<StateFilter>(initialState);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<HeldRequestRow | null>(null);
  const [selectedRefused, setSelectedRefused] = useState<{ row: PendingRequestRow; group: RefusedGroup } | null>(null);
  const [batch, setBatch] = useState<{ items: BatchAllowItem[]; sets: AllowSetItem[]; choice?: LifetimeChoice } | null>(null);
  const [denying, setDenying] = useState<TableRow[] | null>(null);
  const [answered, setAnswered] = useState<ReadonlySet<string>>(new Set());
  const [allowedRefused, setAllowedRefused] = useState<ReadonlySet<string>>(new Set());
  // A refused request that was allowed but whose policy could not be delivered (the machine is offline): its row stays, with the line and Retry delivery. By the key of the row.
  const [undelivered, setUndelivered] = useState<Readonly<Record<string, AllowResult>>>({});
  const toast = useContext(ToastContext);
  // The Allows whose success was already told (a record that ends is announced once).
  const announced = useRef(new Set<string>());
  const [result, setResult] = useState<{ tone: 'success' | 'warning' | 'danger'; text: string } | null>(null);
  const [dismissError, setDismissError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<Readonly<Record<string, string>>>({});
  const [infos, setInfos] = useState<Readonly<Record<string, { text: string; more?: { title: string; lines: string[] } }>>>({});
  const [setsAnswered, setSetsAnswered] = useState<ReadonlySet<string>>(new Set());
  const [setsActive, setSetsActive] = useState<Readonly<Record<string, AllowSetItem>>>({});
  const clearSelection = useRef<(() => void) | null>(null);
  const slotOf = useSlotElements();

  // The seconds left of every row are those of the moment the rows arrived: a new list (a refresh) starts the count again.
  const fetchedAt = useMemo(() => Date.now(), [held]);
  const [now, setNow] = useState(() => Date.now());
  const ticking = held.length > 0 || sets.length > 0 || refused.some((g) => g.rows.length > 0);
  useEffect(() => {
    if (!ticking) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking, held, sets]);

  const machineOf = (r: HeldRequestRow): { uuid: string; name: string } => r.machine ?? (allow as Capability).machine;
  const refOf = (r: HeldRequestRow): string => r.machine?.uuid ?? 'self';
  const elapsedSince = (from: number): number => Math.max(0, Math.floor((now - from) / 1000));

  const orphans = Object.values(progress.entries).filter((e) => !held.some((r) => r.id === e.row.id)).map((e) => e.row);
  const heldShown = [...held.filter((r) => !answered.has(r.id)), ...orphans];

  // The end of an Allow of a held request, told once: a toast of at most 8 words, and the row leaves. What the toast cannot carry (the notice recipients were not sent, expired entries
  // removed from the policy) keeps the row as "Allowed" with that line and Dismiss: it is never lost with the row.
  useEffect(() => {
    for (const [id, entry] of Object.entries(progress.entries)) {
      if (announced.current.has(id) || rowProgressOf(entry.record, progress.now).kind !== 'done') continue;
      announced.current.add(id);
      say(toastText(entry.row.command, entry.record.machineName));
      if (warnings[id] === undefined && infos[id] === undefined) leaveRow(id);
    }
    // `say` and `leaveRow` only read the latest state through setters.
  }, [progress.entries]);

  const rows = useMemo<TableRow[]>(() => {
    const out: TableRow[] = [];
    const common = { stateRank: 0, expired: false, showAllow: false, showReview: false, showDeny: false, allowable: false, denyable: false, isSet: false };
    for (const r of heldShown) {
      const at = r.fetchedAtMs ?? fetchedAt;
      const left = Math.max(0, r.secondsLeft - elapsedSince(at));
      const isAnswered = progress.entries[r.id]?.record !== undefined;
      const rowCanAllow = r.canAllow ?? allow?.available === true;
      const target = rowCanAllow ? r.machine ?? allow?.machine : undefined;
      const askedAtMs = r.askedSecondsAgo !== undefined ? at - r.askedSecondsAgo * 1000 : r.reportedAt !== undefined ? r.reportedAt * 1000 : undefined;
      const state = isAnswered ? 'answered' : 'waiting';
      out.push({
        ...common,
        key: `held\u0000${refOf(r)}\u0000${r.id}`,
        rowId: `held\u0000${refOf(r)}\u0000${r.id}`,
        kind: 'single',
        state,
        from: r.peerText,
        to: r.machine?.name ?? r.targetName ?? allow?.machine.name ?? '',
        shell: r.shell,
        command: r.command,
        timesText: '1 time',
        askedAtMs,
        askedFallback: r.askedText,
        canAllow: rowCanAllow,
        asked: askedAtMs ?? 0,
        stateRank: isAnswered ? 1 : 0,
        typeLabel: typeText({ kind: 'single' }),
        expired: !isAnswered && left <= 0,
        showAllow: !isAnswered,
        showDeny: !isAnswered,
        allowable: !isAnswered && rowCanAllow && left > 0,
        denyable: !isAnswered && left > 0,
        isSet: false,
        src: { kind: 'held', row: r, target, left, answered: isAnswered },
      });
    }
    for (const group of refused) {
      for (const r of group.rows) {
        const key = refusedKey(group.machine.uuid, r);
        if (allowedRefused.has(key) || isHiddenRequest(hiddenStore.hidden, key, r.lastSeenAt)) continue;
        const rowCanAllow = r.canAllow ?? group.allow.available;
        const kept = undelivered[key] !== undefined;
        out.push({
          ...common,
          key,
          rowId: key,
          kind: 'single',
          state: kept ? 'answered' : 'refused',
          from: r.peerText,
          to: group.machine.name,
          shell: r.shell,
          command: r.command,
          timesText: r.countText,
          askedAtMs: r.lastSeenAt === undefined ? undefined : r.lastSeenAt * 1000,
          askedFallback: r.lastSeenText,
          canAllow: rowCanAllow,
          asked: r.lastSeenAt === undefined ? 0 : r.lastSeenAt * 1000,
          stateRank: kept ? 1 : 2,
          typeLabel: typeText({ kind: 'single' }),
          showAllow: !kept,
          showDeny: !kept,
          allowable: rowCanAllow,
          denyable: true,
          src: { kind: 'refused', row: r, group },
        });
      }
    }
    const liveSets = sets.filter((i) => !setsAnswered.has(i.set.id));
    const keptSets = Object.values(setsActive).filter((a) => !setsAnswered.has(a.set.id) && !liveSets.some((i) => i.set.id === a.set.id));
    for (const item of [...liveSets, ...keptSets]) {
      const left = Math.max(0, item.set.secondsLeft - elapsedSince(item.fetchedAtMs));
      const isAnswered = setsActive[item.set.id] !== undefined;
      const askedAtMs = item.set.askedSecondsAgo === undefined ? undefined : item.fetchedAtMs - item.set.askedSecondsAgo * 1000;
      out.push({
        ...common,
        key: `set\u0000${item.machineRef}\u0000${item.set.id}`,
        rowId: `set\u0000${item.machineRef}\u0000${item.set.id}`,
        kind: 'set',
        state: isAnswered ? 'answered' : 'waiting',
        from: item.set.peerText,
        to: item.set.machine.name,
        shell: '',
        command: item.set.name,
        commandCount: item.set.entries.length,
        searchText: [item.set.name, item.set.tool ?? '', ...item.set.entries.map((e) => e.text)].join('\n'),
        timesText: '1 time',
        askedAtMs,
        askedFallback: '',
        canAllow: item.canAllow,
        asked: askedAtMs ?? 0,
        stateRank: isAnswered ? 1 : 0,
        typeLabel: typeText({ kind: 'set', commandCount: item.set.entries.length }),
        expired: !isAnswered && left <= 0,
        isSet: true,
        showReview: !isAnswered,
        showDeny: !isAnswered,
        // Review opens the entries of the set to tick; the bulk Allow signs a set only when the page proposes at least one entry to sign.
        reviewable: !isAnswered && item.canAllow && left > 0 && item.set.entries.some((e) => e.pickable),
        allowable: !isAnswered && item.canAllow && left > 0 && item.set.entries.some((e) => e.selected),
        denyable: !isAnswered && left > 0,
        src: { kind: 'set', item, left, answered: isAnswered },
      });
    }
    return out;
    // `now` is read through `elapsedSince`: the countdowns follow the clock.
  }, [heldShown.map((r) => r.id).join('|'), held, refused, sets, progress.entries, allow, hiddenStore.hidden, allowedRefused, undelivered, setsAnswered, setsActive, now, fetchedAt]);

  const shown = useMemo(() => filterEntries(rows, { state: stateFilter, query }), [rows, stateFilter, query]);
  const hiddenCount = hiddenTotal(
    hiddenStore.hidden,
    refused.flatMap((g) => g.rows.map((r) => ({ key: refusedKey(g.machine.uuid, r), lastSeenAt: r.lastSeenAt }))).filter((r) => !allowedRefused.has(r.key)),
  );

  // The row of an Allow that ended leaves the table (the request is no longer held, or was answered): its progress is dropped.
  const leaveRow = (id: string) => {
    progress.dismiss(id);
    setAnswered((prev) => new Set(prev).add(id));
    setSelected(null);
  };

  const leave = (row: HeldRequestRow) => {
    setAnswered((prev) => new Set(prev).add(row.id));
    setSelected(null);
    void onRefresh?.('requests');
  };

  const allowed = (row: HeldRequestRow, answer: AllowResult) => {
    // Only what the row cannot say by itself: a warning about the list of notice recipients (without its "[warn]" tag, the line is a warning already).
    const warning = noticeRecipientsText(answer).replace(/^ \[warn\] /, '');
    setWarnings((prev) => ({ ...Object.fromEntries(Object.entries(prev).filter(([id]) => id !== row.id)), ...(warning === '' ? {} : { [row.id]: warning }) }));
    // The expired entries the page dropped from the policy are information (nothing to do): their own neutral line, never in the warning.
    const info = prunedText(answer);
    setInfos((prev) => ({ ...Object.fromEntries(Object.entries(prev).filter(([id]) => id !== row.id)), ...(info === '' ? {} : { [row.id]: { text: info, ...(prunedMore(answer) !== undefined ? { more: prunedMore(answer) as { title: string; lines: string[] } } : {}) } }) }));
    // The page's own data catches up; the progress card stays until the person dismisses it after the end.
    void onRefresh?.('requests');
  };

  // The result of an Allow, said once: a toast of the host (success leaves by itself); without a toast host the same words are a line above the table, never silent.
  const say = (text: string, tone: 'success' | 'info' = 'success') => {
    if (toast === null) setResult({ tone: 'success', text });
    else toast[tone](text);
  };

  const refusedAllowed = (key: string, text: string, tone: 'success' | 'info', extra: { warning: string; info: string }) => {
    setAllowedRefused((prev) => new Set(prev).add(key));
    setSelectedRefused(null);
    say(text, tone);
    // What the toast cannot carry and the person must read (the notice recipients were not sent, expired entries removed): one line, as before.
    if (extra.warning !== '' || extra.info !== '') setResult({ tone: extra.warning !== '' ? 'warning' : 'success', text: [extra.warning, extra.info].filter((t) => t !== '').join(' ') });
    void onRefresh?.('requests');
  };

  const doneRefused = (row: PendingRequestRow, group: RefusedGroup, answer: AllowResult, entry: string) => {
    const key = refusedKey(group.machine.uuid, row);
    // Signed but the machine cannot be reached: the row stays with its line, Retry delivery and Details (the policy is recorded here, nothing was lost).
    if (answer.delivery === 'offline') {
      setUndelivered((prev) => ({ ...prev, [key]: answer }));
      setSelectedRefused(null);
      void onRefresh?.('requests');
      return;
    }
    const said = toastText(entry, answer.target.name);
    const extra = { warning: noticeRecipientsText(answer).replace(/^ \[warn\] /, ''), info: prunedText(answer) };
    // Stored in the relay inbox: allowed, installed at the next poll of the machine (the cause is in the audit log and on the Activity page).
    refusedAllowed(key, deliveryNotice(answer).tone === 'warning' ? `${said}, stored on the relay` : said, deliveryNotice(answer).tone === 'warning' ? 'info' : 'success', extra);
  };

  const hide = (list: TableRow[]) => {
    hiddenStore.hide(list.flatMap((r) => (r.src.kind === 'refused' ? [{ key: r.key, lastSeenAt: r.src.row.lastSeenAt }] : [])));
  };

  // Dismiss of a notice row (decision 100): local, no passphrase and no PIN; the row leaves notices.json of this machine, never an audit line.
  const alreadyAllowed = async (row: PendingRequestRow, group: RefusedGroup): Promise<void> => {
    if (row.notice !== undefined) {
      try {
        await dismissNotice(api.current as AllowApi, row.notice);
      } catch (e) {
        setDismissError(dismissFailureMessage(e));
        throw e;
      }
      setAllowedRefused((prev) => new Set(prev).add(refusedKey(group.machine.uuid, row)));
    }
    void onRefresh?.('requests');
  };

  // Deny of requests somebody waits for: ONE reason for all, one post each, in the order of the table. Refused rows ticked with them are hidden once the callers are answered.
  const sendDeny = async (list: TableRow[], reason: string | undefined): Promise<void> => {
    const waiting = list.flatMap((r) => (r.src.kind === 'held' ? [r.src.row] : []));
    const setRowsToDeny = list.flatMap((r) => (r.src.kind === 'set' ? [r.src.item] : []));
    const done: HeldRequestRow[] = [];
    try {
      for (const r of waiting) {
        await (api.current as AllowApi).post('/deny', { id: r.id, ...(r.machine !== undefined ? { machine: r.machine.uuid } : {}), ...(reason !== undefined ? { reason } : {}) });
        done.push(r);
      }
      // The Deny of a set is the one of its card: the whole set ends, the caller reads it denied with the reason (the PIN was asked by the form).
      for (const item of setRowsToDeny) {
        await resolveSet(api.current as AllowApi, { id: item.set.id, machineRef: item.machineRef, deny: true, ...(reason !== undefined ? { reason } : {}) }, { pinAsked: true });
        setSetsAnswered((prev) => new Set(prev).add(item.set.id));
      }
    } catch (e) {
      // What was answered stays answered: the rows leave, the rest is still there to try again.
      if (done.length > 0) {
        setAnswered((prev) => new Set([...prev, ...done.map((r) => r.id)]));
        void onRefresh?.('requests');
        throw new Error(`${done.length} of ${waiting.length} callers were answered before this failed (they left the table): ${(e as Error).message}`);
      }
      throw e;
    }
  };
  const denied = (list: TableRow[], reason: string | undefined) => {
    const waiting = list.flatMap((r) => (r.src.kind === 'held' ? [r.src.row] : []));
    const hiddenRows = list.filter((r) => r.src.kind === 'refused');
    const deniedSets = list.filter((r) => r.src.kind === 'set').length;
    setAnswered((prev) => new Set([...prev, ...waiting.map((r) => r.id)]));
    hide(hiddenRows);
    setDenying(null);
    const first = waiting[0];
    const setRowsDenied = list.filter((r) => r.src.kind === 'set');
    const what = waiting.length === 1 && deniedSets === 0 && first !== undefined ? `Denied ${first.command}${first.machine !== undefined ? ` on ${first.machine.name} (${first.machine.name} was told)` : ` from ${first.peerText}`}` : waiting.length === 0 && deniedSets === 1 ? `Denied the set "${setRowsDenied[0]?.command ?? ''}"` : `Denied ${waiting.length + deniedSets} requests`;
    setResult({ tone: 'success', text: `${what}: nothing was signed. The caller${waiting.length + deniedSets === 1 ? ' was' : 's were'} told: ${reason ?? NO_REASON_TEXT}${hiddenRows.length > 0 ? `. ${hiddenRows.length} refused ${hiddenRows.length === 1 ? 'request is' : 'requests are'} hidden from the list` : ''}` });
    void onRefresh?.('requests');
  };

  // Deny: a request somebody waits for asks the reason first; a request refused earlier is only hidden (no form, no PIN, nothing sent).
  const deny = (list: TableRow[]) => {
    const waiting = list.filter((r) => r.src.kind === 'held' || r.src.kind === 'set');
    if (waiting.length === 0) {
      hide(list);
      return;
    }
    setDenying(list);
  };

  const allowMany = (list: TableRow[], optionId?: string) => {
    const items: BatchAllowItem[] = list.flatMap((r): BatchAllowItem[] => {
      if (r.src.kind === 'held') {
        return [{ row: r.src.row, machine: machineOf(r.src.row), machineRef: refOf(r.src.row) }];
      }
      if (r.src.kind === 'refused') {
        const p = r.src.row;
        return [{ row: { id: `${REFUSED_ID}${r.key}`, shell: p.shell, command: p.command, peer: p.peer, ...(p.renewal !== undefined ? { renewal: p.renewal } : {}), ...(p.inputDecl !== undefined ? { inputDecl: p.inputDecl } : {}) }, machine: r.src.group.allow.machine, machineRef: r.src.group.machine.uuid }];
      }
      return [];
    });
    const sets = list.flatMap((r) => (r.src.kind === 'set' ? [r.src.item] : []));
    if (items.length > 0 || sets.length > 0) setBatch({ items, sets, ...(optionId !== undefined ? { choice: choiceOfBatchOption(optionId) } : {}) });
  };

  // The sets of a batch Allow once their machines answered: the set leaves the table with one line, a mark that failed is a warning that says the policy IS signed (never silent).
  const onSetsDone = (outcomes: BatchSetOutcome[]) => {
    clearedFromBatch();
    setSetsAnswered((prev) => new Set([...prev, ...outcomes.map((o) => o.item.set.id)]));
    const lines = outcomes.map((o) => (o.status === 'posted' ? `Allowed ${o.picked} ${o.picked === 1 ? 'entry' : 'entries'} of the set "${o.item.set.name}"${o.mark.status === 'marked' ? `; entries ${o.mark.declined.join(', ')} marked declined` : ''}.` : `The set "${o.item.set.name}" was not allowed: ${o.message}`));
    const warnings = outcomes.flatMap((o) => (o.status === 'posted' && o.mark.status === 'failed' ? [o.mark.message] : []));
    const failed = outcomes.some((o) => o.status === 'failed');
    setResult({ tone: failed || warnings.length > 0 ? 'warning' : 'success', text: [...lines, ...warnings].join(' ') });
    void onRefresh?.('requests');
  };

  const onAction = (action: string, row: TableRow) => {
    const src = row.src;
    if (action === 'allow') {
      if (src.kind === 'held') setSelected(src.row);
      else if (src.kind === 'refused') setSelectedRefused({ row: src.row, group: src.group });
    } else if (action === 'review') {
      if (src.kind === 'set') setBatch({ items: [], sets: [src.item] });
    } else if (action === 'deny') {
      deny([row]);
    }
  };

  const onBatchAction = (action: string, list: TableRow[], info?: { skipped: TableRow[]; optionId?: string }) => {
    if (action === 'allow') allowMany(list, info?.optionId);
    else if (action === 'deny') deny(list);
  };

  // The facts the open row of a request or of a set says (task #320): one KeyValueList of the standard table expansion, for every row.
  const factsOf = (r: TableRow): ExpansionFacts => {
    const src = r.src;
    const base = { askedAtMs: r.askedAtMs, askedFallback: r.askedFallback, timesText: r.timesText };
    if (src.kind === 'set') {
      const s = src.item.set;
      return { ...base, kind: 'set', ...(src.item.canAllow ? { signFor: s.machine.name } : {}), set: { count: s.entries.length, ...(s.tool !== undefined ? { tool: s.tool } : {}), ...(s.why !== undefined ? { why: s.why } : {}), digest: s.digest, stdinCount: s.entries.filter((e) => e.stdin !== undefined).length } };
    }
    const p = src.row;
    const machine = src.kind === 'held' ? src.target : r.canAllow ? src.group.allow.machine : undefined;
    const machineUuid = src.kind === 'held' ? src.row.machine?.uuid : src.group.machine.uuid;
    const reach = machineUuid !== undefined ? reachability?.[machineUuid] : undefined;
    return {
      ...base,
      kind: 'single',
      shell: p.shell,
      command: p.command,
      ...(reach !== undefined ? { reachability: reach.text } : {}),
      ...(p.inputDecl !== undefined ? { inputDecl: p.inputDecl } : {}),
      ...(p.renewal !== undefined ? { renewal: { note: p.renewal.note } } : {}),
      ...(src.kind === 'held' && src.row.ask !== undefined ? { ask: src.row.ask } : {}),
      ...(p.note !== undefined ? { note: p.note } : {}),
      ...(p.commandTruncated === true ? { commandTruncated: true } : {}),
      ...(machine !== undefined && !(src.kind === 'held' && src.answered) ? { signFor: machine.name } : {}),
    };
  };

  const commandCell = (r: TableRow): React.ReactNode => (
    <>
      {commandBody(r)}
      {/* How many times it was asked, only when more than once ("x2"): a muted suffix, not a column (the command needs the room). */}
      {timesCaption(r.timesText) !== '' && <Text size="xs" tone="muted" text={timesCaption(r.timesText)} />}
    </>
  );
  // The badges of a refused row, 2 at most (word budget): what the Allow signs, the renewal, then the Reported mark.
  const refusedBadges = (p: PendingRequestRow): React.ReactNode[] =>
    [
      ...(p.inputDecl !== undefined ? [<StdinBadge key="stdin" decl={p.inputDecl} compact />] : []),
      ...(p.renewal !== undefined ? [<Badge key="renewal" label="Renewal" variant="warning" tone="subtle" />] : []),
      ...(p.note !== undefined
        ? [
            <TextRun key="reported" testId="notice-note">
              <Badge label={p.noteShort ?? 'Reported'} variant="default" tone="subtle" title={p.note} />
            </TextRun>,
          ]
        : []),
    ].slice(0, MAX_INLINE_BADGES);
  // What the row says of its Allow. The word is in the State cell (progressOf); under the command (progressNotice): the line of a failure or of a policy not delivered, with its buttons and
  // Details, and the warnings an Allow that succeeded left (the notice recipients, expired entries removed) with Dismiss.
  const progressOf = (r: TableRow): RowProgress | undefined => {
    if (r.src.kind === 'refused') {
      const result = undelivered[refusedKey(r.src.group.machine.uuid, r.src.row)];
      return result === undefined ? undefined : rowProgressOf({ machineName: result.target.name, held: false, startedAt: 0, signed: true, timedOut: false, result, finishedAt: 0 }, 0);
    }
    const entry = r.src.kind === 'held' ? progress.entries[r.src.row.id] : undefined;
    return entry === undefined ? undefined : rowProgressOf(entry.record, progress.now);
  };
  const progressNotice = (h: HeldRequestRow): React.ReactNode => {
    const entry = progress.entries[h.id];
    if (entry === undefined) return null;
    const rp = rowProgressOf(entry.record, progress.now);
    const rowCanAllow = h.canAllow ?? allow?.available === true;
    // A request that ended left the daemon's list (the rows of the page may not have caught up yet); one whose signature or delivery failed is still held: its row comes back.
    const dismiss = { label: 'Dismiss', onClick: () => (entry.record.failed === undefined ? leaveRow(h.id) : progress.dismiss(h.id)) };
    if (rp.kind === 'not-delivered' && entry.record.result !== undefined && api.current !== null) {
      return <RowDeliveryNotice api={api.current} result={entry.record.result} onDelivered={() => progress.delivered(h.id)} onDismiss={dismiss.onClick} />;
    }
    if (rp.kind === 'failed') {
      return <DetailedNotice variant="danger" label={rp.line ?? rp.label} details={rp.details.join('\n')} {...(rp.retryable && rowCanAllow ? { action: { label: 'Allow again', onClick: () => setSelected(h) } } : {})} secondaryAction={dismiss} />;
    }
    if (rp.kind === 'done') {
      const warning = warnings[h.id];
      const info = infos[h.id];
      if (warning === undefined && info === undefined) return null;
      const details = [...(warning !== undefined && info !== undefined ? [info.text] : []), ...(info?.more?.lines ?? [])];
      return <DetailedNotice variant={warning !== undefined ? 'warning' : 'info'} label={warning ?? (info as { text: string }).text} {...(details.length > 0 ? { details: details.join('\n') } : {})} secondaryAction={dismiss} />;
    }
    return null;
  };
  const commandBody = (r: TableRow): React.ReactNode => {
    const src = r.src;
    if (src.kind === 'set') {
      const item = src.item;
      return <CommandCell text={item.set.name} set={{ count: item.set.entries.length, ...(item.set.tool !== undefined ? { tool: item.set.tool } : {}), stdinCount: item.set.entries.filter((e) => e.stdin !== undefined).length }} />;
    }
    if (src.kind === 'held') {
      const h = src.row;
      return (
        <CommandCell text={h.command}>
          {src.answered ? (
            progressNotice(h)
          ) : (
            <>
              <HeldStatusRow compact row={h} choiceFlags={[]} />
              {!r.canAllow && <Text mono size="xs" tone="muted" text={h.nextCommand} />}
            </>
          )}
        </CommandCell>
      );
    }
    const p = src.row;
    const keptKey = refusedKey(src.group.machine.uuid, p);
    const kept = undelivered[keptKey];
    return (
      <CommandCell text={p.command}>
        {kept !== undefined && api.current !== null && (
          <RowDeliveryNotice
            api={api.current}
            result={kept}
            onDelivered={() => {
              say(toastText(entryTextOf(p, 'generic'), src.group.machine.name));
              setAllowedRefused((prev) => new Set(prev).add(keptKey));
              void onRefresh?.('requests');
            }}
            onDismiss={() => setAllowedRefused((prev) => new Set(prev).add(keptKey))}
          />
        )}
        {kept === undefined && refusedBadges(p)}
        {p.commandTruncated === true && <Text tone="muted" size="xs" text="Truncated: only the first part of the command was reported." />}
        {!r.canAllow && <Text mono size="xs" tone="muted" text={p.nextCommand} />}
      </CommandCell>
    );
  };

  // The Type column tells a single request from a set: while no set is in the table it would say "Single" on every row and cost the command 76 px (at 1024 px that was the Command wrapping and the Actions cut off).
  const typeColumn: TableColumn<TableRow> = {
    key: 'typeLabel',
    label: 'Type',
    nowrap: true,
    // A badge with one word (an icon was not understood); the full sentence is its tooltip.
    render: (r) => <Badge label={typeBadge(r.isSet ? 'set' : 'single')} variant={r.isSet ? 'primary' : 'default'} tone="subtle" title={r.typeLabel} />,
  };
  const columns: Array<TableColumn<TableRow>> = [
    ...(rows.some((r) => r.isSet) ? [typeColumn] : []),
    {
      key: 'stateRank',
      label: 'State',
      nowrap: true,
      sortable: true,
      render: (r) => {
        // An Allow in progress or ended on this row: its word replaces the state ("Signing", "Not delivered", "Not signed"), nothing else.
        const rp = progressOf(r);
        if (rp !== undefined) return <Badge label={rp.label} variant={rp.variant} tone="subtle" />;
        const left = r.src.kind === 'held' || r.src.kind === 'set' ? r.src.left : undefined;
        const variant = r.state === 'refused' ? 'default' : r.state === 'answered' ? 'info' : r.expired ? 'danger' : left !== undefined && left <= URGENT_SECONDS ? 'danger' : 'warning';
        return (
          <LabelledStack align="start" gap="0.5">
            <Badge label={r.expired ? 'Expired' : STATE_LABEL[r.state]} variant={variant} tone="subtle" title={r.state === 'refused' && !r.expired ? REFUSED_HINT : undefined} />
            {r.state === 'waiting' && left !== undefined && !r.expired && <Text size="xs" tone="muted" text={leftText(left)} />}
          </LabelledStack>
        );
      },
    },
    {
      key: 'from',
      label: 'From -> To',
      nowrap: true,
      render: (r) => {
        const reach = r.src.kind === 'held' && r.src.row.machine !== undefined ? reachability?.[r.src.row.machine.uuid] : undefined;
        return (
          <LabelledStack align="start" gap="0.5">
            {/* Two lines: who asked, then toward whom. The column stays narrow so the command keeps its room at 1024 px. */}
            <TextRun block wrap="never">
              <MachineName name={r.from} />
            </TextRun>{' '}
            <TextRun block wrap="never">
              <Text text="->" tone="muted" /> <MachineName name={r.to} />
            </TextRun>
            {/* Only a channel that is NOT direct is worth a badge (via relay, unknown): a direct one is the normal case and says nothing. */}
            {reach !== undefined && reach.state !== 'direct' && <Tooltip content={`Reachability: ${reach.text}`}><TextRun><Badge label={reach.state === 'not-direct' ? 'via relay' : 'unknown'} variant={reach.state === 'not-direct' ? 'warning' : 'default'} tone="subtle" /></TextRun></Tooltip>}
          </LabelledStack>
        );
      },
    },
    { key: 'command', label: 'Command', wrap: 'words', render: (r) => commandCell(r) },
    {
      key: 'asked',
      label: 'Asked',
      nowrap: true,
      sortable: true,
      render: (r) => {
        const cell = askedCell(r, now);
        return <Tooltip content={cell.title}><TextRun text={cell.text} /></Tooltip>;
      },
    },
    ColumnHelpers.actions<TableRow>([
      { label: 'Allow', icon: <Icon name="check" size="sm" />, variant: 'primary', action: 'allow', condition: 'showAllow', enabledWhen: 'allowable', disabledReason: 'Allow is not offered for this request: it ended, or this machine cannot sign for the machine that holds it' },
      { label: 'Review', icon: <Icon name="list-checks" size="sm" />, variant: 'primary', action: 'review', condition: 'showReview', enabledWhen: 'reviewable', disabledReason: 'Review is not offered for this set: it ended, or this machine cannot sign for the machine that holds it' },
      { label: 'Deny', icon: <Icon name="x" size="sm" />, variant: 'danger-outline', action: 'deny', condition: 'showDeny', enabledWhen: 'denyable', disabledReason: 'The request ended: nobody waits for an answer' },
    ]),
  ];

  const refusedKeys = new Set(refused.flatMap((g) => g.rows.map((r) => refusedKey(g.machine.uuid, r))));
  const emptyText =
    rows.length === 0 && hiddenCount > 0
      ? `Every refused request is hidden (${hiddenCount}): Show hidden brings them back`
      : rows.length === 0
        ? emptyMessage
        : stateFilter === 'waiting' && query === '' && shown.length === 0
          ? `Nothing is waiting. ${rows.length} refused ${rows.length === 1 ? 'is' : 'are'} behind the Refused filter.`
          : 'No request matches the filters';

  const clearedFromBatch = () => clearSelection.current?.();

  return (
    <VerticalStack gap="gap-3">
      {result !== null && <Notice variant={result.tone} label={result.text} />}
      {dismissError !== null && <Notice variant="danger" label={dismissError} />}
      {hiddenStore.problem !== undefined && <Notice variant="warning" label={`Hidden requests: ${hiddenStore.problem}`} />}
      {lifetime.problem !== undefined && <Notice variant="warning" label={`Allow lifetime: ${lifetime.problem}`} />}
      <DataTable<TableRow>
        rows={shown}
        columns={columns}
        rowKey="rowId"
        emptyMessage={emptyText}
        selectable
        batchActions={[
          { label: 'Allow', action: 'allow', variant: 'primary', options: [...BATCH_LIFETIME_OPTIONS], moreOptions: [...BATCH_LIFETIME_MORE_OPTIONS], mode: 'some', keepSelection: true, appliesTo: 'allowable', disabledReason: 'None of the selected requests can be allowed here: a request that ended or refused cannot be answered' },
          { label: 'Deny', action: 'deny', variant: 'danger-outline', mode: 'some', keepSelection: true, appliesTo: 'denyable', disabledReason: 'None of the selected requests can be denied here' },
        ]}
        onBatchAction={onBatchAction}
        onAction={onAction}
        sortCol="asked"
        sortDir="desc"
        // The standard chevron of every row (single, refused, reported, set): its open row is the facts of the row, the entries of a set below them.
        expansion={EXPANSION}
        renderNode={(_node, ctx) => {
          const row = ctx['row'] as TableRow;
          return (
            // The open row asks for no width: its texts that do not break (a long command, a set name) or that are cut with an ellipsis would otherwise widen the whole table beyond its container.
            <LabelledStack direction="block" contained>
              <VerticalStack gap="gap-2">
                <KeyValueList ariaLabel={`Details of ${row.command}`} items={expansionItems(factsOf(row), now)} />
                {row.src.kind === 'set' && <DomSlot el={slotOf(row.src.item.set.id)} />}
              </VerticalStack>
            </LabelledStack>
          );
        }}
        filtersTop={
          <LabelledStack direction="row" wrap align="center" gapX="4" gapY="2" inset>
            {machineFilter}
            <FilterChips bind="state" mode="single" options={STATE_OPTIONS} value={[stateFilter]} onChange={(v) => setStateFilter((v[0] ?? 'all') as StateFilter)} />
            <SearchBar size="sm" value={query} onChange={setQuery} debounceMs={0} placeholder="Search commands" ariaLabel="Search commands" />
            {hiddenCount > 0 && <ButtonAction label={`Show hidden (${hiddenCount})`} variant="ghost" size="sm" onClick={hiddenStore.restore} />}
            {rows.some((r) => r.canAllow) && <AllowLifetimeSelect value={lifetime.id} onChange={lifetime.choose} />}
            <SelectionHandle onReady={(clear) => (clearSelection.current = clear)} />
          </LabelledStack>
        }
      />

      {denying !== null && api.current !== null && (
        <Card padding="sm">
          <VerticalStack gap="gap-2">
            <Text size="sm" text={`Deny ${denying.filter((r) => r.src.kind !== 'refused').length} ${denying.filter((r) => r.src.kind !== 'refused').length === 1 ? 'request' : 'requests'}${denying.some((r) => r.src.kind === 'refused') ? ` and hide ${denying.filter((r) => r.src.kind === 'refused').length} refused` : ''}`} />
            <DenyForm
              id={denying.map((r) => r.key).join(',')}
              api={api.current}
              who={denying.filter((r) => r.src.kind !== 'refused').length === 1 ? 'the caller' : 'the callers'}
              send={(reason) => sendDeny(denying, reason)}
              onCancel={() => setDenying(null)}
              onDenied={(reason) => denied(denying, reason)}
            />
          </VerticalStack>
        </Card>
      )}

      {/* The card of every set, mounted here once and shown in the expansion of its row (DomSlot): a folded row keeps its ticks and its progress. */}
      {api.current !== null &&
        rows.flatMap((r) =>
          r.src.kind === 'set'
            ? [
                <SlotPortal el={slotOf(r.src.item.set.id)} id={r.src.item.set.id} key={r.src.item.set.id}>
                  <VerticalStack as="ul" gap="gap-2">
                    <AllowSetCard
                      set={r.src.item.set}
                      machineRef={r.src.item.machineRef}
                      canAllow={r.src.item.canAllow}
                      allowNote={r.src.item.allowNote}
                      fetchedAtMs={r.src.item.fetchedAtMs}
                      saferMode={saferMode}
                      variant="panel"
                      api={api.current as AllowApi}
                      onActive={(set) => {
                        const item = (r.src as Extract<Src, { kind: 'set' }>).item;
                        setSetsActive((prev) => {
                          const rest = Object.fromEntries(Object.entries(prev).filter(([id]) => id !== item.set.id));
                          return set === null ? rest : { ...rest, [item.set.id]: item };
                        });
                      }}
                      onAnswered={(id, text) => {
                        setSetsAnswered((prev) => new Set(prev).add(id));
                        if (text !== undefined) setResult({ tone: 'success', text });
                        void onRefresh?.('requests');
                      }}
                    />
                  </VerticalStack>
                </SlotPortal>,
              ]
            : [],
        )}

      {selected !== null && (selected.machine !== undefined || allow !== undefined) && api.current !== null && (
        <RowAllow
          key={selected.id}
          row={{ ...selected, command: entryTextOf(selected, 'generic'), ...(entryTextOf(selected, 'generic') !== selected.command ? { typed: true } : {}) }}
          machine={machineOf(selected)}
          lifetimeId={lifetime.id}
          saferMode={saferMode}
          api={api.current}
          onEvent={(event) => progress.handle(selected, machineOf(selected), refOf(selected), event)}
          onClose={() => setSelected(null)}
          onDone={(answer) => allowed(selected, answer)}
        />
      )}
      {selectedRefused !== null && api.current !== null && (
        <RowAllow
          key={refusedKey(selectedRefused.group.machine.uuid, selectedRefused.row)}
          row={{ ...selectedRefused.row, command: entryTextOf(selectedRefused.row, 'generic'), ...(entryTextOf(selectedRefused.row, 'generic') !== selectedRefused.row.command ? { typed: true } : {}) }}
          machine={selectedRefused.group.allow.machine}
          lifetimeId={lifetime.id}
          saferMode={saferMode}
          api={api.current}
          onEvent={(event) => {
            // The row stays in the table until its machine answered: a failure after the signature is told in the line above the table.
            if (event.type === 'failed') setResult({ tone: 'danger', text: `Allow of ${selectedRefused.row.command} on ${selectedRefused.group.allow.machine.name} failed: ${event.message}` });
          }}
          onClose={() => setSelectedRefused(null)}
          onAlreadyAllowed={() => alreadyAllowed(selectedRefused.row, selectedRefused.group)}
          onDone={(answer) => doneRefused(selectedRefused.row, selectedRefused.group, answer, entryTextOf(selectedRefused.row, 'generic'))}
        />
      )}
      {batch !== null && api.current !== null && (
        <BatchAllowDialog
          key={[...batch.items.map((i) => i.row.id), ...batch.sets.map((i) => i.set.id), batch.choice?.kind ?? '', batch.choice?.customText ?? ''].join('|')}
          {...(batch.choice !== undefined ? { initialChoice: batch.choice } : {})}
          items={batch.items}
          sets={batch.sets}
          onSetsDone={onSetsDone}
          entryOf={(row) => (row.id.startsWith(REFUSED_ID) ? row.command : entryTextOf(row, 'generic'))}
          api={api.current}
          onEvent={(item, event) => {
            // Signed: the rows have their own progress now, the selection is no longer needed (a cancelled dialog keeps it).
            if (event.type === 'signed') clearedFromBatch();
            if (!item.row.id.startsWith(REFUSED_ID)) {
              progress.handle(item.row as HeldRequestRow, item.machine, item.machineRef, event);
            } else if (event.type === 'failed') {
              setResult({ tone: 'danger', text: `Allow of ${item.row.command} on ${item.machine.name} failed: ${event.message}` });
            }
          }}
          onDone={(item, answer) => {
            if (!item.row.id.startsWith(REFUSED_ID)) {
              allowed(item.row as HeldRequestRow, answer);
              return;
            }
            const key = item.row.id.slice(REFUSED_ID.length);
            if (refusedKeys.has(key)) {
              setAllowedRefused((prev) => new Set(prev).add(key));
              say(toastText(item.row.command, item.machine.name));
            }
          }}
          onClose={() => setBatch(null)}
        />
      )}
    </VerticalStack>
  );
}
