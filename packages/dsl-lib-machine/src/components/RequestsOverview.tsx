import { inMachines } from '../lib/machineFilter.js';
import React, { useMemo, useRef, useState } from 'react';
import { useEntryIndicator } from '@wadeck-app/app-core-sdk/indicators';
import { Badge, type BadgeVariant, ButtonAction, ButtonLink, Collapsible, CompactMultiSelect, DataTable, HorizontalStack, Notice, Text, VerticalStack, useAbExperiments, useAbTest, useRegisterAbTests, type TableColumn, Tooltip } from '@wadeck-app/dsl-ui';
import { readAdminIdentity, readAdminKeyHint, shellAllowApi, type AllowApi } from '../lib/allowFlow.js';
import { hiddenCount, visibleRows } from '../lib/clearedHistory.js';
import type { AllowSet } from '../lib/allowSetFlow.js';
import { mergeExpired, mergeNotices, type NoticeData } from '../lib/noticeRows.js';
import { remoteWaitLine } from '../lib/remoteWaitLine.js';
import { noteWarning, peerFailureGroups } from '../lib/peerFailureWording.js';
import { DetailedNotice } from './DetailedNotice.js';
import { elevateForRemote, type RemoteOutcome } from '../lib/remoteRequestsFlow.js';
import { useRemoteRequests } from './useRemoteRequests.js';
import { RequestsTable, type RefusedGroup } from './RequestsTable.js';
import { AllowSets, type AllowSetItem } from './AllowSets.js';
import { AllowStyleSwitch } from './AllowStyleSwitch.js';
import { AllowRequestsTable, type PendingRequestRow } from './AllowRequestsTable.js';
import { ConfirmSignModal } from './ConfirmSignModal.js';
import { ExpiredNotices } from './ExpiredNotices.js';
import { BlockTitle } from './forks/BlockTitle.js';
import { LabelledStack } from './forks/LabelledStack.js';
import { TextRun } from './forks/TextRun.js';
import { MachineName } from './MachineName.js';
import { HeldRequests, type HeldRequestRow } from './HeldRequests.js';
import { SOURCE_SUBJECTS, type SourceError } from '../lib/loadFailure.js';
import { SaferModeSwitch } from './SaferModeSwitch.js';
import { SourceFailureNotice } from './SourceFailureNotice.js';
import { useClearedHistory } from './useClearedHistory.js';
import { useAllowStyle } from './useAllowStyle.js';
import { useSaferMode } from './useSaferMode.js';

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
type HistoryTableRow = HistoryRow & { rowId: string };

const EMPTY_HISTORY: HistoryRow[] = [];

type Capability = { available: boolean; machine: { uuid: string; name: string }; note: string };

export interface RequestsOverviewProps {
  /** This machine (`$sources.requests.machine`). */
  self?: { uuid: string; name: string };
  /** The trusted machines (`$sources.machines.machines`): this one and its peers. */
  machines?: Array<{ uuid: string; name: string; self?: boolean; reachable?: string; reachableState?: string }>;
  /** The requests held right now on THIS machine (`$sources.requests.waiting`), soonest deadline first. */
  held?: HeldRequestRow[];
  /** The requests refused on THIS machine because the command is not allowed (`$sources.requests.pending`). */
  pending?: PendingRequestRow[];
  /** Whether Allow is offered for this machine (`$sources.requests.allow`). */
  allow?: Capability;
  /** Whether this machine may ask the others (`$sources.requests.remote`): the admin machine only. */
  remote?: { available: boolean; note: string };
  /** What OTHER machines reported (`$sources.requests.notices`): held and refused requests, not verified live. Shown without a passphrase; the live rows of the pull (admin key unlocked) replace them. */
  notices?: NoticeData[];
  /** Why the notices may be incomplete (`$sources.requests.noticesError`); shown as a warning when not empty. */
  noticesError?: string;
  /** Held requests of other machines whose deadline passed with no end notice (`$sources.requests.expired`): shown as Expired with Dismiss, never as live cards (decision 100). */
  expired?: NoticeData[];
  /** The sets of commands that callers asked THIS machine for in one request (`$sources.requests.sets`): one card each, with a checkbox per entry. A set grants nothing until a policy is signed. */
  sets?: AllowSet[];
  /** Why the sets may be missing (`$sources.requests.setsError`); shown as a warning when not empty. */
  setsError?: string;
  emptyMessage?: string;
  /** The audit log of THIS machine (`$sources.requests.history`). Shown only for "All machines" and "this machine": the log of another machine is not here, so a peer filter hides it. Absent: no section. */
  history?: HistoryRow[];
  /**
   * The failed sources of the page (`$ctx.$sourceErrors`): a failed read of `requests` or `machines` is the notice of the page (what it is, Retry) instead of lists that read as empty.
   * @ctxDefault $sourceErrors
   */
  sourceErrors?: Record<string, SourceError>;
  /**
   * Re-runs the page's sources, so the lists are the daemon's own after an allow or a deny. Defaults to the page's $refresh.
   * @ctxDefault $refresh
   */
  onRefresh?: (source?: string) => Promise<void>;
}

const KIND_VARIANT: Record<string, BadgeVariant> = { run: 'info', refused: 'warning', session: 'default', document: 'default' };
const HISTORY_COLUMNS: Array<TableColumn<HistoryTableRow>> = [
  { key: 'whenText', label: 'When', nowrap: true, render: (r) => r.whenText },
  { key: 'peerText', label: 'From', nowrap: true, render: (r) => r.peerText },
  // The kind is one of a fixed list: a badge (never bare text), the variant of the entry or of its kind, an unknown kind shown as it is.
  { key: 'kind', label: 'Kind', nowrap: true, render: (r) => <Badge label={r.kind} variant={r.kindTone ?? KIND_VARIANT[r.kind] ?? 'default'} tone="subtle" {...(r.kindTitle !== undefined ? { title: r.kindTitle } : {})} /> },
  // A sentence (what happened): it wraps between words, never inside one.
  { key: 'text', label: 'What', wrap: 'words', render: (r) => (r.textTitle === undefined ? r.text : <Tooltip content={r.textTitle}><TextRun text={r.text} /></Tooltip>) },
];
// Layout B: no Kind column (it stays on the Activity page, with its Badge and tooltip).
const HISTORY_COLUMNS_B = HISTORY_COLUMNS.filter((c) => c.key !== 'kind');
/** Rows of the "Recent activity" fold of layout B; the whole log is on the Activity page. */
const HISTORY_B_ROWS = 5;
const ACTIVITY_ROUTE = '/modules/machine/activity';
/** The empty text of the tables of layout A (the table of layout B has its own, shorter). */
const A_EMPTY = 'No request is waiting for approval';
const NO_HELD: HeldRequestRow[] = [];
const NO_PENDING: PendingRequestRow[] = [];
const NO_NOTICES: NoticeData[] = [];
const NO_SETS: AllowSet[] = [];
const NO_MACHINES: Array<{ uuid: string; name: string; self?: boolean; reachable?: string; reachableState?: string }> = [];

/** The heading of a table of commands refused earlier, with its one muted line: no caller waits on these, so Allow only changes the list for the next call. */
function RefusedTitle({ children }: { children: React.ReactNode }) {
  return (
    <BlockTitle title={children} hint="Allow only adds the command to the list for next time." />
  );
}

const clock = (ms: number): string => new Date(ms).toTimeString().slice(0, 8);

type RequestsLayout = 'A' | 'B';
const LAYOUT_OPTIONS = {
  A: { label: 'A: two zones', hint: 'The held requests as cards, the sets as cards, then one table of the refused requests per machine.' },
  B: { label: 'B: one table', hint: 'ONE table (the standard DataTable) for the held, the answered and the refused requests, and the sets of commands: Type, State, From -> To, Command, Times, Asked, Action; selection with Allow and Deny for several.' },
} as const;

/**
 * How the page is laid out is an A/B test of the dock of the host (dev only, `dev --ab-tests`). In production the host runs no experiment and the page is B. Without any host (a
 * component rendered alone) it is the reference A, which every test of the cards and of the tables per machine keeps checking until A is deleted.
 */
function useRequestsLayout(): RequestsLayout {
  const host = useAbExperiments();
  const test = useAbTest<RequestsLayout>({ id: 'requests-layout', label: 'Requests layout', initial: 'B', options: LAYOUT_OPTIONS });
  useRegisterAbTests([test]);
  if (host === null) {
    return 'A';
  }
  return host.enabled ? test.value : 'B';
}

/**
 * The held and refused requests of ALL the trusted machines, with a machine filter. This machine's own come from the page; the others are loaded on
 * demand by the admin machine: the page signs a read-only requests-list per peer IN THE BROWSER with the admin key (passphrase asked once, then the unlocked key is kept in the page's memory for the chosen idle time: decision 92; the passphrase is never
 * stored), the daemon forwards it, the peer answers (same authorization as the CLI `machine requests <machine>`). Allow signs the policy of the machine the row
 * belongs to. Deny of a request held elsewhere is sent by the daemon of this machine to the machine that holds it (it must name this machine among its notice recipients).
 *
 * @registryCategory composite
 * @registryTags requests allow hold policy admin machines
 */
export function RequestsOverview({ self, machines = NO_MACHINES, held = NO_HELD, pending = NO_PENDING, allow, remote, notices = NO_NOTICES, noticesError = '', expired = NO_NOTICES, sets = NO_SETS, setsError = '', emptyMessage, history, sourceErrors, onRefresh }: RequestsOverviewProps) {
  const layout = useRequestsLayout();
  const allowStyle = useAllowStyle();
  const saferMode = useSaferMode();
  // Clear history is a view filter kept in this browser (per machine): the audit log, the Activity page and `machine log` are untouched.
  const cleared = useClearedHistory(self?.uuid);
  const historyRows = history ?? EMPTY_HISTORY;
  const shownHistory = useMemo(() => visibleRows(historyRows, cleared.before), [historyRows, cleared.before]);
  const hiddenHistory = hiddenCount(historyRows, cleared.before);
  const [chosen, setChosen] = useState<string[]>([]);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const api = useRef<AllowApi | null>(null);
  api.current ??= shellAllowApi();

  const peers = useMemo(() => machines.filter((m) => m.self !== true && m.uuid !== self?.uuid).map((m) => ({ uuid: m.uuid, name: m.name })), [machines, self?.uuid]);
  // The requests of the other machines: pulled by the page itself while the admin key is unlocked (no button to press), see useRemoteRequests.
  const remoteState = useRemoteRequests({ api: api.current, selfUuid: self?.uuid, peers, enabled: remote?.available === true });
  const loaded = remoteState.loaded;
  // The countdown of this machine's own rows runs from the moment the page got them, whatever else is loaded or filtered meanwhile.
  const ownFetchedAt = useMemo(() => Date.now(), [held]);
  const showSelf = inMachines(chosen, self?.uuid);

  const ownRows = useMemo<HeldRequestRow[]>(() => (showSelf ? held.map((r) => ({ ...r, fetchedAtMs: ownFetchedAt, ...(self !== undefined ? { targetName: self.name } : {}) })) : []), [held, showSelf, ownFetchedAt, self]);
  const remoteRows = useMemo<HeldRequestRow[]>(() => {
    if (loaded === null) {
      return [];
    }
    return loaded.outcomes.flatMap((o) => {
      if (!o.ok || !inMachines(chosen, o.peer.uuid)) {
        return [];
      }
      return o.page.waiting.map((w) => ({ ...w, machine: o.page.machine, canAllow: o.page.allow.available, fetchedAtMs: loaded.at }));
    });
  }, [loaded, chosen]);
  // The notices of a machine the page has loaded live are replaced by its live rows; a machine that did not answer keeps its notices.
  const loadedMachines = useMemo(() => new Set((loaded?.outcomes ?? []).flatMap((o) => (o.ok ? [o.peer.uuid] : []))), [loaded]);
  // The countdown of a notice runs from the moment the page got it.
  const noticesFetchedAt = useMemo(() => Date.now(), [notices]);
  const noticeRows = useMemo(() => mergeNotices({ notices, selfUuid: self?.uuid, loadedMachines, machines: chosen, allowAvailable: allow?.available === true }), [notices, self?.uuid, loadedMachines, chosen, allow?.available]);
  const noticeHeld = useMemo<HeldRequestRow[]>(() => noticeRows.held.map((r) => ({ ...r, fetchedAtMs: noticesFetchedAt })), [noticeRows, noticesFetchedAt]);
  const expiredRows = useMemo(() => mergeExpired({ expired, machines: chosen }), [expired, chosen]);
  const rows = useMemo(() => [...ownRows, ...remoteRows, ...noticeHeld].sort((a, b) => a.secondsLeft - b.secondsLeft), [ownRows, remoteRows, noticeHeld]);

  // The sets of commands (allow-set-request.md): this machine's own come with the page, the others from the pull. Statuses and the starting selection are computed on the admin machine.
  const setsFetchedAt = useMemo(() => Date.now(), [sets]);
  const setItems = useMemo<AllowSetItem[]>(() => {
    const own: AllowSetItem[] = showSelf ? sets.map((set) => ({ set, machineRef: 'self', canAllow: allow?.available === true, allowNote: allow?.note ?? '', fetchedAtMs: setsFetchedAt })) : [];
    const others = (loaded?.outcomes ?? []).flatMap((o) =>
      o.ok && inMachines(chosen, o.peer.uuid) ? (o.page.sets ?? NO_SETS).map((set): AllowSetItem => ({ set, machineRef: o.peer.uuid, canAllow: o.page.allow.available, allowNote: o.page.allow.note, fetchedAtMs: loaded?.at ?? Date.now() })) : [],
    );
    return [...own, ...others];
  }, [sets, showSelf, allow?.available, allow?.note, setsFetchedAt, loaded, chosen]);
  const setErrors = useMemo(
    () => [...(showSelf && setsError !== '' ? [setsError] : []), ...(loaded?.outcomes ?? []).flatMap((o) => (o.ok && inMachines(chosen, o.peer.uuid) && (o.page.setsError ?? '') !== '' ? [o.page.setsError as string] : []))],
    [setsError, showSelf, loaded, chosen],
  );
  // The same problems, each told by the machine it comes from (variant B): one line, the message in Details.
  const setWarnings = useMemo(
    () => [
      ...(showSelf && setsError !== '' && self !== undefined ? [{ machine: self.name, text: setsError }] : []),
      ...(loaded?.outcomes ?? []).flatMap((o) => (o.ok && inMachines(chosen, o.peer.uuid) && (o.page.setsError ?? '') !== '' ? [{ machine: o.page.machine.name, text: o.page.setsError as string }] : [])),
    ],
    [setsError, showSelf, self, loaded, chosen],
  );

  // The figure next to "Requests" in the side menu: what waits for the admin's answer (held and refused) on EVERY machine this page lists, whatever the machine filter. The shell reads
  // the local route only, so the pulled lists of the other machines reach the menu through this page. The lists a pull got stay listed when the key locks (the page says when they were
  // loaded), and the figure keeps matching what is listed. When the page goes away the indicator is cleared and the shell shows the count of the local route again.
  const allNotices = useMemo(() => (chosen.length === 0 ? noticeRows : mergeNotices({ notices, selfUuid: self?.uuid, loadedMachines, machines: [], allowAvailable: allow?.available === true })), [chosen, noticeRows, notices, self?.uuid, loadedMachines, allow?.available]);
  const waitingCount =
    held.length +
    pending.length +
    sets.length +
    (loaded?.outcomes ?? []).reduce((n, o) => (o.ok ? n + o.page.waiting.length + o.page.pending.length + (o.page.sets ?? NO_SETS).length : n), 0) +
    allNotices.held.length +
    allNotices.refused.reduce((n, s) => n + s.rows.length, 0);
  // A failed read of this machine's requests sets nothing (never an invented 0): the shell keeps its own count.
  useEntryIndicator('machine/requests', sourceErrors?.['requests'] !== undefined || self === undefined ? undefined : { count: waitingCount });

  const options = [...(self !== undefined ? [{ value: self.uuid, label: `${self.name} (this machine)` }] : []), ...peers.map((p) => ({ value: p.uuid, label: p.name }))];
  // One control for both variants: none chosen is every machine. In the row of the filters of the table of variant B it has the toolbar height (like the chips and the search).
  const machineFilter = <CompactMultiSelect size="sm" ariaLabel="Machine" placeholder="All machines" value={chosen} onChange={setChosen} options={options} />;

  const start = async () => {
    setStartError(null);
    try {
      // The PIN first, before the passphrase form (same order as the Allow button).
      await elevateForRemote(api.current as AllowApi);
      // The hint of the key is stored in clear: on screen before the passphrase is typed (a damaged key file stops here, with its fix).
      setHint((await readAdminKeyHint(api.current as AllowApi)) ?? null);
      setModalError(null);
      setAsking(true);
    } catch (e) {
      setStartError((e as Error).message);
    }
  };

  const confirm = (take: () => string | null) => {
    setBusy(true);
    setModalError(null);
    remoteState.unlockAndPull(take).then(
      () => {
        setBusy(false);
        setAsking(false);
      },
      (e: unknown) => {
        setModalError((e as Error).message);
        setBusy(false);
      },
    );
  };

  const failures = loaded?.outcomes.filter((o): o is Extract<RemoteOutcome, { ok: false }> => !o.ok) ?? [];
  const pages = (loaded?.outcomes ?? []).flatMap((o) => (o.ok && inMachines(chosen, o.peer.uuid) ? [o.page] : []));
  // The state of the direct channel of every other machine, from the Machines source (self has none: its requests carry no badge).
  const reachability = useMemo(
    () => Object.fromEntries(machines.filter((m) => m.self !== true && m.reachableState !== undefined && m.reachable !== undefined).map((m) => [m.uuid, { state: m.reachableState as string, text: m.reachable as string }])),
    [machines],
  );
  // The one muted line about the other machines, only while they are being read or slow; when they were read is the tooltip of Refresh. Locked or not, the page pulls by itself (D-requests-peek): there is never an unlock line.
  const remoteLine = remoteWaitLine({ peers, answered: remoteState.answered, loadedAt: loaded === null ? null : clock(loaded.at), pulling: remoteState.pulling, asked: remoteState.asked, slow: remoteState.slow, failed: remoteState.error !== null });

  // The failed sources of the page, each told by what it is. Where the requests were never read, nothing below is shown: empty lists would read as "nothing is waiting".
  const refresh = onRefresh === undefined ? undefined : () => onRefresh();
  // One literal read per source of the page: `viewSourceErrors.test.ts` looks for them.
  const failed: Array<[string, SourceError | undefined]> = [
    ['requests', sourceErrors?.['requests']],
    ['machines', sourceErrors?.['machines']],
  ];
  const present = failed.flatMap(([key, error]) => (error === undefined ? [] : [{ key, error }]));
  // The same cause for both sources (the daemon is down: both reads fail the same way) is ONE alert with ONE Retry, naming both.
  const first = present[0];
  const second = present[1];
  const sameCause = first !== undefined && second !== undefined && first.error.message === second.error.message && first.error.status === second.error.status;
  const alerts = sameCause
    ? [<SourceFailureNotice key={first.key} source={first.key} subject={`${SOURCE_SUBJECTS[first.key] ?? first.key} and ${SOURCE_SUBJECTS[second.key] ?? second.key}`} error={first.error} onRefresh={refresh} />]
    : present.map(({ key, error }) => <SourceFailureNotice key={key} source={key} error={error} onRefresh={refresh} />);
  // Variant B: every machine's refused requests as groups of ONE table (this machine's own, the pulled ones, the reported ones).
  const refusedGroups: RefusedGroup[] = [
    ...(showSelf && self !== undefined ? [{ machine: self, allow: allow ?? { available: false, machine: self, note: '' }, rows: pending }] : []),
    ...pages.map((page) => ({ machine: page.machine, allow: page.allow, rows: page.pending })),
    ...noticeRows.refused.map((section) => ({ machine: section.machine, allow: { available: allow?.available === true, machine: section.machine, note: '' }, rows: section.rows })),
  ];
  if (sourceErrors?.['requests'] !== undefined && self === undefined) {
    return <VerticalStack gap="gap-4">{alerts}</VerticalStack>;
  }

  return (
    <VerticalStack gap="gap-4">
      {alerts}
      {/* The line under the row of controls sits closer to it than the blocks of the page do. */}
      <VerticalStack gap="gap-2">
      <HorizontalStack wrap align="items-end" gap="gap-3">
        {/* Variant B draws the machine filter in the row of the filters of its table. */}
        {layout === 'A' && machineFilter}
        {/* The time of the last read is here, not in a line of its own. A span: the button does not take the aria-describedby of the tooltip. */}
        {remote?.available === true && peers.length > 0 && (
          <Tooltip content={loaded === null ? 'Not read yet' : `Updated ${clock(loaded.at)}`}>
            <TextRun>
              <ButtonAction label="Refresh" variant="secondary" disabled={remoteState.pulling} onClick={remoteState.refresh} />
            </TextRun>
          </Tooltip>
        )}
        {/* Locked and a machine refused the peek (not a recipient, too old): signing the list with the admin key is the way to read it. */}
        {remote?.available === true && peers.length > 0 && !remoteState.unlocked && failures.length > 0 && <ButtonAction label="Unlock" variant="secondary" onClick={() => void start()} />}
        {allow?.available === true && (
          <LabelledStack direction="row" wrap align="end" gapX="6" gapY="2" pushEnd>
            <SaferModeSwitch value={saferMode.on} onChange={saferMode.choose} problem={saferMode.problem} />
            {layout === 'A' && <AllowStyleSwitch value={allowStyle.style} onChange={allowStyle.choose} problem={allowStyle.problem} />}
          </LabelledStack>
        )}
      </HorizontalStack>
      {remote?.available === true && peers.length > 0 && remoteLine !== null && <Text size="sm" tone="muted" text={remoteLine} live />}
      </VerticalStack>
      {remote !== undefined && !remote.available && remote.note !== '' && <Notice variant="default" label={remote.note} />}
      {remote?.available === true && peers.length === 0 && <Notice variant="default" label="This machine trusts no other machine yet: there is nothing to load (see the Machines page)." />}
      {startError !== null && <Notice variant="danger" label={startError} />}
      {remoteState.error !== null && <Notice variant="danger" label={remoteState.error} />}
      {noticesError !== '' && <DetailedNotice variant="danger" label="Notices from the other machines may be missing." details={noticesError} />}
      {/* One line per cause, the names merged; Retry reads the machines again (the ones that ask for the key have the Unlock button above); the whole message is in Details. */}
      {peerFailureGroups(failures.filter((f) => inMachines(chosen, f.peer.uuid)).map((f) => ({ name: f.peer.name, message: f.message }))).map((g) => (
        <DetailedNotice key={g.line} variant="warning" label={g.line} details={g.details} {...(g.action === 'retry' ? { action: { label: 'Retry', onClick: remoteState.refresh, disabled: remoteState.pulling } } : {})} />
      ))}

      {layout === 'B' ? (
        <>
          {setWarnings.map((w) => (
            <DetailedNotice key={`${w.machine}${w.text}`} variant="warning" label={`Sets of commands on ${w.machine} are not shown.`} details={w.text} />
          ))}
          {/* What a machine reports about its own list (a broken audit log, a cut list) is said above the table: 100 rows would hide it. One line each, the whole text in Details. */}
          {pages
            .flatMap((page) => [
              ...(!page.chainOk ? [{ variant: 'warning' as const, line: `${page.machine.name}: its audit log is broken.`, details: page.chainText }] : []),
              ...page.notes.map((n) => ({ variant: 'default' as const, ...noteWarning(page.machine.name, n) })),
            ])
            .map((w) => (
              <DetailedNotice key={w.line} variant={w.variant} label={w.line} {...(w.details !== undefined ? { details: w.details } : {})} />
            ))}
          <RequestsTable
            selfUuid={self?.uuid}
            held={rows}
            {...(allow !== undefined ? { allow } : {})}
            refused={refusedGroups}
            sets={setItems}
            saferMode={saferMode.on}
            machineFilter={machineFilter}
            reachability={reachability}
            {...(emptyMessage !== undefined ? { emptyMessage } : {})}
            {...(onRefresh !== undefined ? { onRefresh } : {})}
          />
          <ExpiredNotices collapsed rows={expiredRows} {...(onRefresh !== undefined ? { onRefresh } : {})} />
        </>
      ) : (
        <>
      <HeldRequests rows={rows} allow={allow} {...(setItems.length === 0 ? { emptyLabel: `No held request${chosen.length === 0 ? '' : ' for the chosen machines'}.` } : {})} reachability={reachability} allowStyle={allowStyle.style} saferMode={saferMode.on} {...(onRefresh !== undefined ? { onRefresh } : {})} />
      <AllowSets items={setItems} errors={setErrors} saferMode={saferMode.on} {...(onRefresh !== undefined ? { onRefresh } : {})} />
      <ExpiredNotices rows={expiredRows} {...(onRefresh !== undefined ? { onRefresh } : {})} />

      {showSelf && (
        <VerticalStack gap="gap-2">
          <RefusedTitle>Refused earlier{self !== undefined && <> on <MachineName name={self.name} /></>}: nobody is waiting</RefusedTitle>
          <AllowRequestsTable rows={pending} allow={allow} emptyMessage={emptyMessage ?? A_EMPTY} {...(onRefresh !== undefined ? { onRefresh } : {})} />
        </VerticalStack>
      )}
      {/* A machine with nothing refused has no section: an empty table per machine would only repeat "nothing". Its failures and notes (a cut list, a broken log) still show. */}
      {pages.filter((page) => page.pending.length > 0 || !page.chainOk || page.notes.length > 0).map((page) => (
        <VerticalStack key={page.machine.uuid} gap="gap-2">
          <RefusedTitle>Refused earlier on <MachineName name={page.machine.name} />: nobody is waiting</RefusedTitle>
          {!page.chainOk && <Notice variant="warning" label={page.chainText} />}
          {/* The cut list is told first: 100 rows below would hide it. */}
          {page.notes.map((n) => (
            <Notice key={n} variant="default" label={n} />
          ))}
          <AllowRequestsTable rows={page.pending} allow={page.allow} emptyMessage={`No refused request on ${page.machine.name}`} />
        </VerticalStack>
      ))}

      {noticeRows.refused.map((section) => (
        <VerticalStack key={section.machine.uuid} gap="gap-2">
          <RefusedTitle>Refused earlier on <MachineName name={section.machine.name} />: nobody is waiting</RefusedTitle>
          <AllowRequestsTable rows={section.rows} allow={{ available: allow?.available === true, machine: section.machine, note: '' }} emptyMessage={`No refused request on ${section.machine.name}`} {...(onRefresh !== undefined ? { onRefresh } : {})} />
        </VerticalStack>
      ))}
        </>
      )}

      {/* The audit log is the one of THIS machine: under a peer filter it would read as that peer's history, so it is not shown (the Machine filter says which machine the page is about). */}
      {showSelf && history !== undefined && layout === 'B' && (
        <>
          {/* Layout B: the same audit log behind a closed fold, the 5 newest rows without the Kind column (it stays on the Activity page), only when there is something to show. */}
          {cleared.problem !== undefined && <Notice variant="warning" label={`History view: ${cleared.problem}`} />}
          {shownHistory.length > 0 && (
            <Collapsible title={`Recent activity (${shownHistory.length})`}>
              <VerticalStack gap="gap-2">
                <HorizontalStack wrap align="items-center" justify="justify-between" gap="gap-2">
                  <ButtonLink to={ACTIVITY_ROUTE} label="All in Activity" variant="link" />
                  {self !== undefined && <ButtonAction label="Clear history" variant="secondary" size="sm" onClick={() => cleared.set((shownHistory[0] as HistoryRow).at)} />}
                </HorizontalStack>
                <DataTable<HistoryTableRow> rows={shownHistory.slice(0, HISTORY_B_ROWS).map((h, i) => ({ ...h, rowId: String(i) }))} columns={HISTORY_COLUMNS_B} rowKey="rowId" emptyMessage="No entry in the audit log" />
              </VerticalStack>
            </Collapsible>
          )}
          {hiddenHistory > 0 && (
            <HorizontalStack>
              <ButtonAction label={`Show cleared (${hiddenHistory})`} variant="ghost" size="sm" onClick={() => cleared.set(null)} />
            </HorizontalStack>
          )}
        </>
      )}
      {showSelf && history !== undefined && layout === 'A' && (
        <VerticalStack gap="gap-2">
          <LabelledStack direction="row" wrap align="center" gapX="3" gapY="1">
            <BlockTitle title="History of this machine" />
            {self !== undefined && shownHistory.length > 0 && <ButtonAction label="Clear history" variant="secondary" size="sm" onClick={() => cleared.set((shownHistory[0] as HistoryRow).at)} />}
            {hiddenHistory > 0 && <ButtonAction label={`Show cleared (${hiddenHistory})`} variant="ghost" size="sm" onClick={() => cleared.set(null)} />}
          </LabelledStack>
          {cleared.problem !== undefined && <Notice variant="warning" label={`History view: ${cleared.problem}`} />}
          <DataTable<HistoryTableRow>
            rows={shownHistory.map((h, i) => ({ ...h, rowId: String(i) }))}
            columns={HISTORY_COLUMNS}
            rowKey="rowId"
            emptyMessage={hiddenHistory > 0 ? `History cleared: ${hiddenHistory} ${hiddenHistory === 1 ? 'entry' : 'entries'} hidden. The audit log is untouched.` : 'No entry in the audit log'}
          />
        </VerticalStack>
      )}

      {asking && (
        <ConfirmSignModal
          title="Unlock the admin key to see the other machines"
          details={[]}
          warning=""
          summary={`Reads what is waiting on ${peers.map((p) => p.name).join(', ')}: nothing is run or changed.`}
          confirmLabel="Sign and show"
          busy={busy}
          error={modalError}
          hint={hint}
          // With the extension: one `requests-list` per machine, one click in its window for each (no timer, no batch). The pairing reads the admin key of this machine when pressed.
          extensionSigning
          extensionIdentity={self === undefined ? undefined : () => readAdminIdentity(api.current as AllowApi, self.uuid)}
          onConfirm={confirm}
          onCancel={() => setAsking(false)}
        />
      )}
    </VerticalStack>
  );
}
