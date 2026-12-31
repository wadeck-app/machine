import { useMemo } from 'react';
import type { AllowApi } from '../lib/allowFlow.js';
import type { AllowSet } from '../lib/allowSetFlow.js';
import type { SourceError } from '../lib/loadFailure.js';
import { inMachines } from '../lib/machineFilter.js';
import { machinesToHold, mergeExpired, mergeNotices, type NoticeData } from '../lib/noticeRows.js';
import type { RemoteOutcome } from '../lib/remoteRequestsFlow.js';
import type { Capability, RefusedGroup } from '../lib/requestsTableRows.js';
import type { PendingRequestRow } from './requestRows.js';
import type { AllowSetItem } from './requestRows.js';
import type { HeldRequestRow } from './requestRows.js';
import { useRemoteRequests } from './useRemoteRequests.js';
import type { BadgeSources } from './useRequestsRows.js';

const NO_SETS: AllowSet[] = [];

/** A machine that did not answer: its failure, and when what is listed for it was last read (MACH-250; absent: nothing is listed from what is kept). */
export type OverviewFailure = Extract<RemoteOutcome, { ok: false }> & { kept?: { cacheAt: number | undefined } };

export interface OverviewDataInput {
  api: AllowApi;
  self: { uuid: string; name: string } | undefined;
  machines: Array<{ uuid: string; name: string; self?: boolean; leftAside?: boolean; reachable?: string; reachableState?: string; reachableSeenAt?: number }>;
  held: HeldRequestRow[];
  pending: PendingRequestRow[];
  allow: Capability | undefined;
  remoteAvailable: boolean;
  notices: NoticeData[];
  expired: NoticeData[];
  sets: AllowSet[];
  setsError: string;
  sourceErrors: Record<string, SourceError> | undefined;
  /** The machine filter: the uuids chosen, none is every machine. */
  chosen: string[];
}

/**
 * The lists of the page, from what this machine says (the page's sources) and what the other machines said (pulled live while the admin key is unlocked, or reported as notices):
 * the held rows, the sets, the refused groups, the notices, the reachability of the peers, and the figure next to "Requests" in the side menu.
 */
export function useOverviewData({ api, self, machines, held, pending, allow, remoteAvailable, notices, expired, sets, setsError, sourceErrors, chosen }: OverviewDataInput) {
  const allPeers = useMemo(() => machines.filter((m) => m.self !== true && m.uuid !== self?.uuid).map((m) => ({ uuid: m.uuid, name: m.name, leftAside: m.leftAside === true })), [machines, self?.uuid]);
  // The machines the page asks: one left aside (log-settings.json) is never contacted, its stored notices stay listed.
  const peers = useMemo(() => allPeers.filter((p) => !p.leftAside).map(({ uuid, name }) => ({ uuid, name })), [allPeers]);
  // The requests of the other machines: pulled by the page itself while the admin key is unlocked (no button to press), see useRemoteRequests.
  // The machines the page knows offline (the probe of the Machines source failed): the timer does not dial them every 15 s, Refresh does.
  const offline = useMemo(() => machines.filter((m) => m.self !== true && m.reachableState === 'not-direct').map((m) => m.uuid), [machines]);
  const remoteState = useRemoteRequests({ api, selfUuid: self?.uuid, peers, enabled: remoteAvailable, offline });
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
      return o.page.waiting.map((w) => ({ ...w, machine: o.page.machine, canAllow: o.page.allow.available, allowOffNote: o.page.allow.note, fetchedAtMs: loaded.atByPeer[o.peer.uuid] ?? loaded.at }));
    });
  }, [loaded, chosen]);
  // The notices of a machine the page has loaded live are replaced by its live rows; a machine that did not answer keeps its notices.
  const loadedMachines = useMemo(() => new Set((loaded?.outcomes ?? []).flatMap((o) => (o.ok ? [o.peer.uuid] : []))), [loaded]);
  // The countdown of a notice runs from the moment the page got it.
  const noticesFetchedAt = useMemo(() => Date.now(), [notices]);
  // MACH-136: until the first read of a machine ends (live answer or known failure), its stored notices are not shown: the live list would replace them a moment later.
  const { readOnce, error: readError, answered } = remoteState;
  const holdMachines = useMemo(() => machinesToHold({ peers, enabled: remoteAvailable, readOnce, error: readError, answered }), [peers, remoteAvailable, readOnce, readError, answered]);
  // The held machines that have something to show once read: the table says it reads them, never that nothing is waiting.
  const holding = useMemo(() => peers.filter((p) => holdMachines.has(p.uuid) && inMachines(chosen, p.uuid) && notices.some((n) => n.machine === p.uuid)).map((p) => p.name), [peers, holdMachines, chosen, notices]);
  const noticeRows = useMemo(() => mergeNotices({ notices, selfUuid: self?.uuid, loadedMachines, holdMachines, machines: chosen, allowAvailable: allow?.available === true }), [notices, self?.uuid, loadedMachines, holdMachines, chosen, allow?.available]);
  const noticeHeld = useMemo<HeldRequestRow[]>(() => noticeRows.held.map((r) => ({ ...r, fetchedAtMs: noticesFetchedAt })), [noticeRows, noticesFetchedAt]);
  const expiredRows = useMemo(() => mergeExpired({ expired, machines: chosen }), [expired, chosen]);
  const rows = useMemo(() => [...ownRows, ...remoteRows, ...noticeHeld].sort((a, b) => a.secondsLeft - b.secondsLeft), [ownRows, remoteRows, noticeHeld]);

  // The sets of commands (allow-set-request.md): this machine's own come with the page, the others from the pull. Statuses and the starting selection are computed on the admin machine.
  const setsFetchedAt = useMemo(() => Date.now(), [sets]);
  const setItems = useMemo<AllowSetItem[]>(() => {
    const own: AllowSetItem[] = showSelf ? sets.map((set) => ({ set, machineRef: 'self', canAllow: allow?.available === true, allowNote: allow?.setNote ?? allow?.note ?? '', ...(allow?.setNote === undefined ? {} : { noAdminCommand: true }), fetchedAtMs: setsFetchedAt })) : [];
    const others = (loaded?.outcomes ?? []).flatMap((o) =>
      o.ok && inMachines(chosen, o.peer.uuid) ? (o.page.sets ?? NO_SETS).map((set): AllowSetItem => ({ set, machineRef: o.peer.uuid, canAllow: o.page.allow.available, allowNote: o.page.allow.setNote ?? o.page.allow.note, ...(o.page.allow.setNote === undefined ? {} : { noAdminCommand: true }), fetchedAtMs: loaded?.atByPeer[o.peer.uuid] ?? loaded?.at ?? Date.now() })) : [],
    );
    return [...own, ...others];
  }, [sets, showSelf, allow?.available, allow?.note, allow?.setNote, setsFetchedAt, loaded, chosen]);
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

  // The lists of EVERY machine this page lists, whatever the machine filter: the table makes the figure next to "Requests" in the side menu from them (useRequestsTable), once what the owner
  // hid, answered or allowed here is taken out: the figure is the number of rows of the table, not the number the sources held when they were read. The shell reads the local route only, so the
  // pulled lists of the other machines reach the menu through this page. The lists a pull got stay listed when the key locks (the page says when they were loaded).
  const allNotices = useMemo(() => (chosen.length === 0 ? noticeRows : mergeNotices({ notices, selfUuid: self?.uuid, loadedMachines, holdMachines, machines: [], allowAvailable: allow?.available === true })), [chosen, noticeRows, notices, self?.uuid, loadedMachines, holdMachines, allow?.available]);
  const badge = useMemo<BadgeSources | undefined>(() => {
    // This machine unknown: no figure (never an invented 0), the shell keeps the count of the local route.
    if (self === undefined) {
      return undefined;
    }
    const outcomes = (loaded?.outcomes ?? []).flatMap((o) => (o.ok ? [{ peer: o.peer, page: o.page }] : []));
    const allHeld: HeldRequestRow[] = [
      ...held.map((r) => ({ ...r, fetchedAtMs: ownFetchedAt, targetName: self.name })),
      ...outcomes.flatMap(({ peer, page }) => page.waiting.map((w) => ({ ...w, machine: page.machine, canAllow: page.allow.available, allowOffNote: page.allow.note, fetchedAtMs: loaded?.atByPeer[peer.uuid] ?? loaded?.at ?? Date.now() }))),
      ...allNotices.held.map((r) => ({ ...r, fetchedAtMs: noticesFetchedAt })),
    ];
    const allRefused: RefusedGroup[] = [
      { machine: self, allow: allow ?? { available: false, machine: self, note: '' }, rows: pending },
      ...outcomes.map(({ page }) => ({ machine: page.machine, allow: page.allow, rows: page.pending })),
      ...allNotices.refused.map((section) => ({ machine: section.machine, allow: { available: allow?.available === true, machine: section.machine, note: '' }, rows: section.rows })),
    ];
    const allSets: AllowSetItem[] = [
      ...sets.map((set): AllowSetItem => ({ set, machineRef: 'self', canAllow: allow?.available === true, allowNote: allow?.setNote ?? allow?.note ?? '', ...(allow?.setNote === undefined ? {} : { noAdminCommand: true }), fetchedAtMs: setsFetchedAt })),
      ...outcomes.flatMap(({ peer, page }) => (page.sets ?? NO_SETS).map((set): AllowSetItem => ({ set, machineRef: peer.uuid, canAllow: page.allow.available, allowNote: page.allow.setNote ?? page.allow.note, ...(page.allow.setNote === undefined ? {} : { noAdminCommand: true }), fetchedAtMs: loaded?.atByPeer[peer.uuid] ?? loaded?.at ?? Date.now() }))),
    ];
    return { held: allHeld, refused: allRefused, sets: allSets };
  }, [self, held, pending, sets, allow, loaded, allNotices, ownFetchedAt, noticesFetchedAt, setsFetchedAt]);

  // A machine that did not answer but whose kept requests are listed (MACH-250) is a failure too: its line says so, with Wake.
  const failures: OverviewFailure[] = (loaded?.outcomes ?? []).flatMap((o): OverviewFailure[] => (!o.ok ? [o] : o.page.offline === undefined ? [] : [{ peer: o.peer, ok: false, message: o.page.offline.message, kept: { cacheAt: o.page.offline.cacheAt } }]));
  const pages = (loaded?.outcomes ?? []).flatMap((o) => (o.ok && inMachines(chosen, o.peer.uuid) ? [o.page] : []));
  // The state of the direct channel of every other machine, from the Machines source (self has none: its requests carry no badge).
  const reachability = useMemo(
    () =>
      Object.fromEntries(
        machines
          .filter((m) => m.self !== true && m.reachableState !== undefined && m.reachable !== undefined)
          .map((m) => [m.uuid, { state: m.reachableState as string, text: m.reachable as string, ...(m.reachableSeenAt !== undefined ? { seenAt: m.reachableSeenAt } : {}) }]),
      ),
    [machines],
  );
  // Variant B: every machine's refused requests as groups of ONE table (this machine's own, the pulled ones, the reported ones).
  const refusedGroups: RefusedGroup[] = [
    ...(showSelf && self !== undefined ? [{ machine: self, allow: allow ?? { available: false, machine: self, note: '' }, rows: pending }] : []),
    ...pages.map((page) => ({ machine: page.machine, allow: page.allow, rows: page.pending })),
    ...noticeRows.refused.map((section) => ({ machine: section.machine, allow: { available: allow?.available === true, machine: section.machine, note: '' }, rows: section.rows })),
  ];
  return { allPeers, peers, holding, remoteState, badge, loaded, showSelf, rows, noticeRows, expiredRows, setItems, setErrors, setWarnings, failures, pages, reachability, refusedGroups };
}
