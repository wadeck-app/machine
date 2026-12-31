import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CompactMultiSelect, VerticalStack } from '@wadeck-app/dsl-ui';
import { shellAllowApi, type AllowApi } from '../lib/allowFlow.js';
import type { AllowSet } from '../lib/allowSetFlow.js';
import type { NoticeData } from '../lib/noticeRows.js';
import { SOURCE_SUBJECTS, type SourceError } from '../lib/loadFailure.js';
import type { PendingRequestRow } from './requestRows.js';
import type { HeldRequestRow } from './requestRows.js';
import { RemoteUnlockModal } from './RemoteUnlockModal.js';
import { RequestsControls } from './RequestsControls.js';
import { agoText } from '../lib/agoText.js';
import { peerFailureLines } from '../lib/peerFailureLines.js';
import { peerFailureKind, wakeFailureText } from '../lib/peerFailureWording.js';
import { PeerFailureLines } from './PeerFailureLines.js';
import { NetworkStrip } from './NetworkStrip.js';
import { useNetworkMachines } from './useNetworkMachines.js';
import { RequestsHistory, type HistoryRow } from './RequestsHistory.js';
import { RequestsLayoutB } from './RequestsLayoutB.js';
import { RequestsNotices } from './RequestsNotices.js';
import { SourceFailureNotice } from './SourceFailureNotice.js';
import { useOverviewData } from './useOverviewData.js';
import { useRemoteUnlock } from './useRemoteUnlock.js';
import { useSaferMode } from './useSaferMode.js';
export type { HistoryRow } from './RequestsHistory.js';

const NO_HELD: HeldRequestRow[] = [];
const NO_PENDING: PendingRequestRow[] = [];
const NO_NOTICES: NoticeData[] = [];
const NO_SETS: AllowSet[] = [];
const NO_MACHINES: Array<{ uuid: string; name: string; self?: boolean; reachable?: string; reachableState?: string; reachableSeenAt?: number }> = [];

type Capability = { available: boolean; machine: { uuid: string; name: string }; note: string };

export interface RequestsOverviewProps {
  /** This machine (`$sources.requests.machine`). */
  self?: { uuid: string; name: string };
  /** The trusted machines (`$sources.machines.machines`): this one and its peers. */
  machines?: Array<{ uuid: string; name: string; self?: boolean; leftAside?: boolean; reachable?: string; reachableState?: string; reachableSeenAt?: number }>;
  /** The requests held right now on THIS machine (`$sources.requests.waiting`), soonest deadline first. */
  held?: HeldRequestRow[];
  /** The requests refused on THIS machine because the command is not allowed (`$sources.requests.pending`). */
  pending?: PendingRequestRow[];
  /** Days after which a refusal is hidden (`$sources.requests.refusedKeepDays`): said on the "hidden" line. */
  refusedKeepDays?: number;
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

function sameSourceFailure(a: SourceError, b: SourceError): boolean {
  return a.message === b.message && a.status === b.status;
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
export function RequestsOverview({ self, machines = NO_MACHINES, held = NO_HELD, pending = NO_PENDING, allow, remote, notices = NO_NOTICES, noticesError = '', expired = NO_NOTICES, sets = NO_SETS, setsError = '', emptyMessage, history, sourceErrors, onRefresh, refusedKeepDays }: RequestsOverviewProps) {
  const saferMode = useSaferMode();
  const [chosen, setChosen] = useState<string[]>([]);
  const apiRef = useRef<AllowApi | null>(null);
  apiRef.current ??= shellAllowApi();
  const api = apiRef.current;
  const data = useOverviewData({ api, self, machines, held, pending, allow, remoteAvailable: remote?.available === true, notices, expired, sets, setsError, sourceErrors, chosen });
  const { allPeers, peers, remoteState, loaded, showSelf, pages } = data;
  const unlock = useRemoteUnlock(api, remoteState);

  // MACH-250: the Wake button of a machine that did not answer. Only the click of the person sends a wake signal. A wake that got no answer is the proof (its cause says so) that the machine is
  // asleep or off: that cause then replaces the failure of the read for that machine; a wake that could not be tried is told as it is (no claim about the machine).
  const [waking, setWaking] = useState<string[]>([]);
  const [wakeResults, setWakeResults] = useState<Record<string, string>>({});
  const [wakeCauses, setWakeCauses] = useState<Record<string, string>>({});
  const failedUuids = data.failures.map((f) => f.peer.uuid).join(',');
  useEffect(() => {
    // A machine that answers again is no longer "asleep": its wake cause and result go.
    const failing = new Set(failedUuids.split(',').filter((u) => u !== ''));
    setWakeCauses((c) => (Object.keys(c).some((u) => !failing.has(u)) ? Object.fromEntries(Object.entries(c).filter(([u]) => failing.has(u))) : c));
    setWakeResults((r) => (Object.keys(r).some((u) => !failing.has(u)) ? Object.fromEntries(Object.entries(r).filter(([u]) => failing.has(u))) : r));
  }, [failedUuids]);
  const wakeMachine = async (uuid: string): Promise<void> => {
    const name = peers.find((p) => p.uuid === uuid)?.name ?? 'The machine';
    setWaking((w) => [...w, uuid]);
    // The wake request itself is the wait: the daemon answers when the machine answers, or when its wake window (60 s or more, up to 90 s) ends with the cause.
    setWakeResults((r) => ({ ...r, [uuid]: `Waking ${name}... (usually a few seconds)` }));
    try {
      await api.elevate();
      await api.post('/wake', { machine: uuid });
      setWakeCauses(({ [uuid]: _gone, ...rest }) => rest);
      setWakeResults((r) => ({ ...r, [uuid]: `${name} answered the wake signal. Reading its requests...` }));
      // The machine answers now: the chips of the machines (the page's Machines source) and its requests are read again.
      void onRefresh?.('machines').catch(() => undefined);
      remoteState.refresh();
    } catch (e) {
      const message = (e as Error).message;
      if (peerFailureKind(message) === 'asleep') {
        setWakeCauses((c) => ({ ...c, [uuid]: message }));
        setWakeResults(({ [uuid]: _gone, ...rest }) => rest);
      } else {
        setWakeResults((r) => ({ ...r, [uuid]: wakeFailureText(message) }));
      }
    } finally {
      setWaking((w) => w.filter((u) => u !== uuid));
    }
  };

  const options = [...(self !== undefined ? [{ value: self.uuid, label: `${self.name} (this machine)` }] : []), ...allPeers.map((p) => ({ value: p.uuid, label: p.name }))];
  // None chosen is every machine. In the row of the filters of the table it has the toolbar height (like the chips and the search).
  const machineFilter = <CompactMultiSelect size="sm" ariaLabel="Machine" placeholder="All machines" value={chosen} onChange={setChosen} options={options} />;
  // The state of the other machines (reading, slow, offline, unreachable) is told once, by the strip; when they were read is the tooltip of Refresh. Locked or not, the page pulls by itself (D-requests-peek): there is never an unlock line.
  const heldPerMachine = Object.fromEntries(peers.map((p) => [p.uuid, data.rows.filter((r) => r.machine?.uuid === p.uuid).length + data.refusedGroups.filter((g) => g.machine.uuid === p.uuid).reduce((n, g) => n + g.rows.filter((r) => r.old !== true).length, 0)]));
  const network = useNetworkMachines({ peers, reachability: data.reachability, remoteState, held: heldPerMachine });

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
  const sameCause = first !== undefined && second !== undefined && sameSourceFailure(first.error, second.error);
  const alerts = sameCause
    ? [<SourceFailureNotice key={first.key} source={first.key} subject={`${SOURCE_SUBJECTS[first.key] ?? first.key} and ${SOURCE_SUBJECTS[second.key] ?? second.key}`} error={first.error} onRefresh={refresh} />]
    : present.map(({ key, error }) => <SourceFailureNotice key={key} source={key} error={error} onRefresh={refresh} />);
  if (sourceErrors?.['requests'] !== undefined && self === undefined) {
    return <VerticalStack gap="gap-4">{alerts}</VerticalStack>;
  }

  return (
    <VerticalStack gap="gap-4">
      {alerts}
      <RequestsControls
        remoteAvailable={remote?.available === true}
        peerCount={peers.length}
        leftAside={allPeers.filter((p) => p.leftAside).map((p) => p.name)}
        remoteState={remoteState}
        loaded={loaded}
        hasFailures={data.failures.length > 0}
        allowAvailable={allow?.available === true}
        saferMode={saferMode}
        onUnlock={() => void unlock.start()}
      />
      <RequestsNotices remote={remote} peerCount={allPeers.length} startError={unlock.startError} remoteState={remoteState} noticesError={noticesError} />
      <NetworkStrip machines={network.machines} nowMs={network.nowMs} />
      <PeerFailureLines lines={peerFailureLines(data.failures.map((f) => ({ name: f.peer.name, uuid: f.peer.uuid, message: wakeCauses[f.peer.uuid] ?? f.message, ...(f.kept === undefined ? {} : { kept: f.kept.cacheAt === undefined ? {} : { asOf: agoText(Math.floor(Date.now() / 1000) - f.kept.cacheAt) } }) })), { self: self?.name ?? 'this machine', unlocked: remoteState.unlocked })} onRetry={(uuid) => (uuid === undefined ? remoteState.refresh() : remoteState.retry(uuid))} onWake={(uuid) => void wakeMachine(uuid)} waking={waking} wakeResults={wakeResults} retrying={remoteState.retrying} />

      <RequestsLayoutB selfUuid={self?.uuid} rows={data.rows} allow={allow} refusedGroups={data.refusedGroups} setItems={data.setItems} setWarnings={data.setWarnings} pages={pages} saferMode={saferMode.on} machineFilter={machineFilter} reachability={data.reachability} expiredRows={data.expiredRows} emptyMessage={data.holding.length > 0 ? `Reading the requests of ${data.holding.join(', ')}...` : emptyMessage} onRefresh={onRefresh} refusedKeepDays={refusedKeepDays} badge={sourceErrors?.['requests'] !== undefined ? undefined : data.badge} />

      {/* The audit log is the one of THIS machine: under a peer filter it would read as that peer's history, so it is not shown (the Machine filter says which machine the page is about). */}
      <RequestsHistory history={history} self={self} show={showSelf} />
      <RemoteUnlockModal unlock={unlock} peers={peers} self={self} api={api} />
    </VerticalStack>
  );
}
