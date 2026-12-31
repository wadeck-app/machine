import React from 'react';
import { noteWarning } from '../lib/peerFailureWording.js';
import type { RemotePage } from '../lib/remoteRequestsFlow.js';
import type { Capability, RefusedGroup } from '../lib/requestsTableRows.js';
import type { AllowSetItem } from './requestRows.js';
import { DetailedNotice } from './DetailedNotice.js';
import { ExpiredNotices, type ExpiredRow } from './ExpiredNotices.js';
import type { HeldRequestRow } from './requestRows.js';
import { RequestsTable } from './RequestsTable.js';
import type { BadgeSources } from './useRequestsRows.js';

export interface RequestsLayoutBProps {
  selfUuid: string | undefined;
  rows: HeldRequestRow[];
  allow: Capability | undefined;
  refusedGroups: RefusedGroup[];
  setItems: AllowSetItem[];
  setWarnings: Array<{ machine: string; text: string }>;
  pages: RemotePage[];
  saferMode: boolean;
  machineFilter: React.ReactNode;
  reachability: Record<string, { state: string; text: string }>;
  expiredRows: ExpiredRow[];
  emptyMessage: string | undefined;
  badge: BadgeSources | undefined;
  refusedKeepDays: number | undefined;
  onRefresh: ((source?: string) => Promise<void>) | undefined;
}

/** Layout B: the warnings of the machines about their own lists, then ONE table for everything that waits or was refused, then the expired notices. */
export function RequestsLayoutB({ selfUuid, rows, allow, refusedGroups, setItems, setWarnings, pages, saferMode, machineFilter, reachability, expiredRows, emptyMessage, onRefresh, badge, refusedKeepDays }: RequestsLayoutBProps) {
  return (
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
        selfUuid={selfUuid}
        held={rows}
        {...(allow !== undefined ? { allow } : {})}
        refused={refusedGroups}
        sets={setItems}
        saferMode={saferMode}
        machineFilter={machineFilter}
        reachability={reachability}
        {...(badge !== undefined ? { badge } : {})}
        {...(refusedKeepDays !== undefined ? { refusedKeepDays } : {})}
        {...(emptyMessage !== undefined ? { emptyMessage } : {})}
        {...(onRefresh !== undefined ? { onRefresh } : {})}
      />
      <ExpiredNotices collapsed rows={expiredRows} {...(onRefresh !== undefined ? { onRefresh } : {})} />
    </>
  );
}
