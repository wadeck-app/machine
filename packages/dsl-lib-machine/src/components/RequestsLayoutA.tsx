import React from 'react';
import { Notice, VerticalStack } from '@wadeck-app/dsl-ui';
import type { MergedNotices } from '../lib/noticeRows.js';
import type { RemotePage } from '../lib/remoteRequestsFlow.js';
import type { Capability } from '../lib/requestsTableRows.js';
import { AllowRequestsTable, type PendingRequestRow } from './AllowRequestsTable.js';
import { AllowSets, type AllowSetItem } from './AllowSets.js';
import { ExpiredNotices, type ExpiredRow } from './ExpiredNotices.js';
import { BlockTitle } from './forks/BlockTitle.js';
import { HeldRequests, type HeldRequestRow } from './HeldRequests.js';
import { MachineName } from './MachineName.js';
import type { useAllowStyle } from './useAllowStyle.js';

/** The empty text of the tables of layout A (the table of layout B has its own, shorter). */
const A_EMPTY = 'No request is waiting for approval';

/** The heading of a table of commands refused earlier, with its one muted line: no caller waits on these, so Allow only changes the list for the next call. */
function RefusedTitle({ children }: { children: React.ReactNode }) {
  return <BlockTitle title={children} hint="Allow only adds the command to the list for next time." />;
}

export interface RequestsLayoutAProps {
  self: { uuid: string; name: string } | undefined;
  showSelf: boolean;
  rows: HeldRequestRow[];
  allow: Capability | undefined;
  pending: PendingRequestRow[];
  setItems: AllowSetItem[];
  setErrors: string[];
  pages: RemotePage[];
  noticeRows: MergedNotices;
  expiredRows: ExpiredRow[];
  /** How many machines the filter chose (none is every machine). */
  chosenCount: number;
  reachability: Record<string, { state: string; text: string }>;
  allowStyle: ReturnType<typeof useAllowStyle>;
  saferMode: boolean;
  emptyMessage: string | undefined;
  onRefresh: ((source?: string) => Promise<void>) | undefined;
}

/** Layout A (the reference): the held requests as cards, the sets as cards, then one table of the refused requests per machine. */
export function RequestsLayoutA({ self, showSelf, rows, allow, pending, setItems, setErrors, pages, noticeRows, expiredRows, chosenCount, reachability, allowStyle, saferMode, emptyMessage, onRefresh }: RequestsLayoutAProps) {
  const refresh = onRefresh !== undefined ? { onRefresh } : {};
  return (
    <>
      <HeldRequests rows={rows} allow={allow} {...(setItems.length === 0 ? { emptyLabel: `No held request${chosenCount === 0 ? '' : ' for the chosen machines'}.` } : {})} reachability={reachability} allowStyle={allowStyle.style} saferMode={saferMode} {...refresh} />
      <AllowSets items={setItems} errors={setErrors} saferMode={saferMode} {...refresh} />
      <ExpiredNotices rows={expiredRows} {...refresh} />

      {showSelf && (
        <VerticalStack gap="gap-2">
          <RefusedTitle>Refused earlier{self !== undefined && <> on <MachineName name={self.name} /></>}: nobody is waiting</RefusedTitle>
          <AllowRequestsTable rows={pending} allow={allow} emptyMessage={emptyMessage ?? A_EMPTY} {...refresh} />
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
          <AllowRequestsTable rows={section.rows} allow={{ available: allow?.available === true, machine: section.machine, note: '' }} emptyMessage={`No refused request on ${section.machine.name}`} {...refresh} />
        </VerticalStack>
      ))}
    </>
  );
}
