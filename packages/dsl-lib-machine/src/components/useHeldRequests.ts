import { useEffect, useMemo, useRef, useState } from 'react';
import { noticeRecipientsText, prunedMore, prunedText, shellAllowApi, type AllowApi, type AllowResult } from '../lib/allowFlow.js';
import { type AllowScope } from '../lib/genericAllow.js';
import type { LifetimeChoice } from '../lib/lifetimeChoice.js';
import { lifetimeMemory, startChoiceOf } from '../lib/quickAllow.js';
import type { BatchItem } from './BatchAllowBar.js';
import { NO_REASON_TEXT } from './DenyForm.js';
import type { HeldRequestRow, HeldRequestsProps } from './HeldRequests.js';
import { useAllowProgress } from './useAllowProgress.js';

const NO_ROWS: HeldRequestRow[] = [];

/** Adds or removes `id` in a set kept in a state. */
const withMember = <T>(set: ReadonlySet<T>, id: T, on: boolean): ReadonlySet<T> => {
  const next = new Set(set);
  if (on) {
    next.add(id);
  } else {
    next.delete(id);
  }
  return next;
};

/**
 * The state of the held requests list: the countdown, what each card picked (lifetime, scope, ticks, open Details), which cards were answered, the lines the owner has to read next
 * to a progress, and the actions that follow an Allow or a Deny. The signing itself lives in the answer of each card (HeldAnswer).
 */
export function useHeldRequests({ rows = NO_ROWS, allow, onRefresh, inline }: Pick<HeldRequestsProps, 'rows' | 'allow' | 'onRefresh'> & { inline: boolean }) {
  const [selected, setSelected] = useState<HeldRequestRow | null>(null);
  // Inline style: the cards ticked for one batch.
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  // The lifetime the owner picked on a card (a card not touched starts from `startChoiceOf`), and the cards whose Details are open.
  const [choices, setChoices] = useState<Readonly<Record<string, LifetimeChoice>>>({});
  const [detailsOpen, setDetailsOpen] = useState<ReadonlySet<string>>(new Set());
  // What each card allows: the generic template of a read-only request (the default, user rule 2026-12-05) or the exact command. A card without a proposal has no entry here.
  const [scopes, setScopes] = useState<Readonly<Record<string, AllowScope>>>({});
  const [denying, setDenying] = useState<string | null>(null);
  const [answered, setAnswered] = useState<ReadonlySet<string>>(new Set());
  // The one short line of a Deny (nothing else shows it). An Allow has none: its card says everything.
  const [result, setResult] = useState<string | null>(null);
  // A line the owner has to read next to the progress of a request (the list of notice recipients was not sent ...).
  const [warnings, setWarnings] = useState<Readonly<Record<string, string>>>({});
  // What needs no action (the expired entries removed from the policy): a neutral line, apart from the warnings.
  const [infos, setInfos] = useState<Readonly<Record<string, { text: string; more?: { title: string; lines: string[] } }>>>({});
  const api = useRef<AllowApi | null>(null);
  api.current ??= shellAllowApi();
  const progress = useAllowProgress<HeldRequestRow>(api.current);

  // The seconds left of every row are those of the moment the rows arrived: a new list (a refresh) starts the count again.
  const fetchedAt = useMemo(() => Date.now(), [rows]);
  const [now, setNow] = useState(() => Date.now());
  const ticking = rows.length > 0;
  useEffect(() => {
    if (!ticking) {
      return undefined;
    }
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking, rows]);

  // A request that was allowed stays as a card while its progress is shown, even after the page's list no longer has it.
  const orphans = Object.values(progress.entries).filter((e) => !rows.some((r) => r.id === e.row.id)).map((e) => e.row);
  const visible = [...rows.filter((r) => !answered.has(r.id)), ...orphans];
  const canAllow = allow?.available === true;
  const elapsedSince = (from: number): number => Math.max(0, Math.floor((now - from) / 1000));
  const secondsOf = (r: HeldRequestRow): number => elapsedSince(r.fetchedAtMs ?? fetchedAt);

  const markAnswered = (id: string) => setAnswered((prev) => new Set(prev).add(id));

  const leave = (row: HeldRequestRow) => {
    markAnswered(row.id);
    setSelected(null);
    setDenying(null);
    // The page's own data catches up (the request leaves the held list); a failure is reported by the page's notifier.
    void onRefresh?.('requests');
  };

  const allowed = (row: HeldRequestRow, answer: AllowResult) => {
    // Only what the card cannot say by itself: a warning about the list of notice recipients (without its "[warn]" tag, the line is a warning already).
    const warning = noticeRecipientsText(answer).replace(/^ \[warn\] /, '');
    setWarnings((prev) => ({ ...Object.fromEntries(Object.entries(prev).filter(([id]) => id !== row.id)), ...(warning === '' ? {} : { [row.id]: warning }) }));
    // The expired entries the page dropped from the policy are information (nothing to do): their own neutral line, never in the warning.
    const info = prunedText(answer);
    setInfos((prev) => ({ ...Object.fromEntries(Object.entries(prev).filter(([id]) => id !== row.id)), ...(info === '' ? {} : { [row.id]: { text: info, ...(prunedMore(answer) !== undefined ? { more: prunedMore(answer) as { title: string; lines: string[] } } : {}) } }) }));
    setDenying(null);
    // The page's own data catches up; the card stays (with its progress) until the person dismisses it after the end.
    void onRefresh?.('requests');
  };

  const denied = (row: HeldRequestRow, reason: string | undefined) => {
    setResult(`Denied ${row.command}${row.machine !== undefined ? ` on ${row.machine.name} (${row.machine.name} was told)` : ` from ${row.peerText}`}: nothing was signed. The caller was told: ${reason ?? NO_REASON_TEXT}`);
    leave(row);
  };

  const machineOf = (r: HeldRequestRow) => r.machine ?? (allow as NonNullable<typeof allow>).machine;
  const progressFor = (r: HeldRequestRow) => (event: Parameters<typeof progress.handle>[3]) => progress.handle(r, machineOf(r), r.machine?.uuid ?? 'self', event);
  // The ticked requests that can still be allowed (no progress yet, not expired), in the order of the list.
  const batchItems: Array<BatchItem<HeldRequestRow>> = inline
    ? visible
        .filter((r) => ticked.has(r.id) && progress.entries[r.id] === undefined && (r.canAllow ?? canAllow) && r.secondsLeft - secondsOf(r) > 0)
        .map((r) => ({ row: r, machine: machineOf(r), machineRef: r.machine?.uuid ?? 'self' }))
    : [];

  const choiceOf = (r: HeldRequestRow): LifetimeChoice => choices[r.id] ?? startChoiceOf(r);
  const choose = (r: HeldRequestRow, choice: LifetimeChoice) => {
    lifetimeMemory.remember(choice);
    setChoices((prev) => ({ ...prev, [r.id]: choice }));
  };
  const toggleDetails = (id: string) => setDetailsOpen((prev) => withMember(prev, id, !prev.has(id)));
  const tick = (id: string, on: boolean) => setTicked((prev) => withMember(prev, id, on));
  const scopeOf = (r: HeldRequestRow): AllowScope => scopes[r.id] ?? 'generic';
  const setScope = (r: HeldRequestRow, scope: AllowScope) => setScopes((prev) => ({ ...prev, [r.id]: scope }));

  // Answered: the card shows the progress of an Allow. (A card that moves between the two groups when its signing fails loses that failure: the test 'a wrong passphrase after the dialog closed' broke, so the group follows the existence of the progress only.)
  const isAnswered = (r: HeldRequestRow): boolean => progress.entries[r.id]?.record !== undefined;
  const waiting = visible.filter((r) => !isAnswered(r));
  const answeredCards = visible.filter(isAnswered);

  return { api, progress, selected, setSelected, ticked, setTicked, detailsOpen, denying, setDenying, result, warnings, infos, visible, waiting, answeredCards, canAllow, secondsOf, markAnswered, allowed, denied, machineOf, progressFor, batchItems, choiceOf, choose, toggleDetails, tick, scopeOf, setScope };
}
