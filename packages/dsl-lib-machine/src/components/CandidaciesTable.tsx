import React, { useRef, useState } from 'react';
import { Badge, type BadgeVariant, ButtonAction, Collapsible, DataTable, HorizontalStack, Markdown, Notice, Text, VerticalStack, VerticalTimeline, type TableColumn, type TimelineStep } from '@wadeck-app/dsl-ui';
import { shellAllowApi, type AllowApi } from '../lib/allowFlow.js';
import { overlayApproval, type ApprovalProgress } from '../lib/approvalTimeline.js';
import type { ApproveRow } from '../lib/approveFlow.js';
import type { SourceError } from '../lib/loadFailure.js';
import { statusHeadlineOf } from '../lib/problemHeadline.js';
import { ApproveCandidacyPanel } from './ApproveCandidacyPanel.js';
import { CommandNotice } from './CommandNotice.js';
import { SourceFailureNotice } from './SourceFailureNotice.js';
import { RejectCandidacyConfirm } from './RejectCandidacyConfirm.js';
import { SecurityCodeCompare } from './forks/SecurityCodeCompare.js';
import { useFocusReturn } from './useFocusReturn.js';
import { CardTitle } from './forks/CardTitle.js';
import { EmptyNote } from './forks/EmptyNote.js';
import { FocusRoot } from './forks/FocusRoot.js';
import { LabelledStack } from './forks/LabelledStack.js';

/** One row of the Candidacies list, as the module backend answers it. */
export type CandidacyTableRow = ApproveRow & {
  ageText: string;
  statusText: string;
  /** Markdown of the row expansion (never empty). */
  bindingText: string;
  /** The relay can still take a decision (pending, not expired): Reject is offered. */
  canDecide: boolean;
  /** Pending, usable key, random, uuid and code, no problem: Approve is offered. */
  canApprove: boolean;
};

export interface CandidaciesTableProps {
  /** The candidacies of the page (`$sources.candidacies.candidacies`). */
  rows?: CandidacyTableRow[];
  /** The steps the module computed from the relay data (`$sources.candidacies.timeline`); this page lays what it proves over them while it approves. Absent: no timeline. */
  timeline?: TimelineStep[];
  emptyMessage?: string;
  /**
   * The failed sources of the page (`$ctx.$sourceErrors`): a failed load of `candidacies` is one alert above the table instead of an empty table that reads as "nothing pending".
   * @ctxDefault $sourceErrors
   */
  sourceErrors?: Record<string, SourceError>;
  /**
   * The security codes the module kept after the approvals made from this page (`$sources.candidacies.approvals`): the relay purges the candidacy random once approved,
   * so the code cannot be recomputed later. Public values, shown again until the candidate had time to confirm on its own machine.
   */
  approvals?: Array<{ uuid: string; name: string; code: string; ageText: string }>;
  /** Why the module could not read the kept codes (`$sources.candidacies.approvalsProblem`, the fix included). Empty: no problem. */
  approvalsProblem?: string;
  /**
   * Runs a named action of the view (here `reject`, with its confirmation and its reload) for a row.
   * @ctxDefault
   */
  onAction?: (action: string, row: CandidacyTableRow, options?: { body?: unknown }) => void;
  /**
   * Re-runs the page's sources, so the list is the relay's own after an approval. Defaults to the page's `$refresh`.
   * @ctxDefault $refresh
   */
  onRefresh?: (source?: string) => Promise<void>;
}

// What the page says when nothing is pending: the next step, not only the absence.
export const NO_CANDIDACY = 'No pending candidacy. Run `machine join` on the new machine to enroll it.';

// Four columns that fit at 1024 px, whatever the text (UX review 4): the name is one line cut at a fixed width (the whole name is its tooltip and the first line of the row
// expansion), the age and the buttons never wrap, the status is the column that gives way: a short headline that WRAPS at its spaces and never inside a word, so the buttons
// stay in view next to the timeline. The hostname and the address are in the row expansion, and the rest of a long status (the problems of the candidacy) too.
function statusVariant(r: { statusText: string; problems: readonly string[] }): BadgeVariant {
  if (r.problems.length > 0) return 'danger';
  if (r.statusText.startsWith('Approved')) return 'success';
  if (r.statusText.startsWith('Relay status')) return 'default';
  return 'warning';
}
const COLUMNS_BASE: Array<TableColumn<CandidacyTableRow>> = [
  { key: 'name', label: 'Name', nowrap: true, render: (r) => <Text text={r.name} truncate maxWidth="3xs" /> },
  { key: 'ageText', label: 'Age', nowrap: true, render: (r) => r.ageText },
  // The status is one of a short list (pending, cannot be approved, approved, relay status): a badge, the whole text is its tooltip.
  { key: 'statusText', label: 'Status', wrap: 'words', render: (r) => <Badge label={statusHeadlineOf(r)} variant={statusVariant(r)} tone="subtle" {...(statusHeadlineOf(r) !== r.statusText ? { title: r.statusText } : {})} /> },
];

// Our wording for a step this page holds no record of: not "To do" (it would claim the step is still ahead). The other statuses keep the dsl-ui words.
const TIMELINE_STATUS_LABELS = { unrecorded: 'Not recorded by this page' };
// The same rule as the details of the row expansion: never empty, markdown of the module.
const EXPANSION = { $type: 'CandidacyDetails' };

// Why an expired candidacy has no Reject: the relay drops a candidacy when it expires and answers 404 to a decision on it (poc-node lib/machines/store.js, getCandidacy), so
// there is nothing to reject; the candidate posts a new one.
const NOTHING_TO_REJECT = '- Nothing to reject: the relay drops an expired candidacy and refuses a decision on it. The candidate runs `machine join --resume` to post a new one.';

// The row expansion: the whole name (the cell cuts it), the status sentence when the cell shows only its headline, then the details of the module.
function expansionText(row: CandidacyTableRow): string {
  // The details of the module start with the name already: it is added only when they do not carry it (never twice).
  const lines = /^- name: /m.test(row.bindingText) ? [] : [`- name: ${row.name}`];
  if (statusHeadlineOf(row) !== row.statusText) {
    lines.push(`- status: ${row.statusText}`);
  }
  if (!row.canDecide && row.problems.some((p) => /is expired/.test(p))) {
    lines.push(NOTHING_TO_REJECT);
  }
  return `${lines.join('\n')}\n${row.bindingText}`;
}

/**
 * The Candidacies page: the timeline of the approval and the table of the candidacies, with Approve and Reject on each pending row. Approve signs IN THE BROWSER
 * with the admin passphrase asked at every approval (admin-ui.md, "Approve from the page"); Reject is the action of the view, as before. Both ask and report INLINE, in a
 * panel under the table: never an overlay over the timeline that follows the approval, and nothing of the page is blocked while an approval runs.
 *
 * @registryCategory composite
 * @registryTags candidacies approve reject admin enrollment
 */
export function CandidaciesTable({ rows = [], timeline, emptyMessage = NO_CANDIDACY, sourceErrors, approvals = [], approvalsProblem = '', onAction, onRefresh }: CandidaciesTableProps) {
  const [selected, setSelected] = useState<CandidacyTableRow | null>(null);
  const [progress, setProgress] = useState<ApprovalProgress | undefined>(undefined);
  const [problem, setProblem] = useState<string | null>(null);
  // The candidacy whose rejection waits for the person's confirmation (an inline region that names it).
  const [rejecting, setRejecting] = useState<CandidacyTableRow | null>(null);
  // An approval is signing, sending the documents or retrying: no other one may start, and the person is told why.
  const [running, setRunning] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const latest = useRef<ApprovalProgress | undefined>(undefined);
  const root = useRef<HTMLElement>(null);
  // A closed panel gives the focus back to the button that opened it (to the list when the row is gone), never to the page body.
  const focus = useFocusReturn(root, rows);
  // Stable for the panel: it is told when an approval runs, and the refusal said for a second one goes when it stops.
  const onRunning = (value: boolean) => {
    setRunning(value);
    if (!value) {
      setRefusal(null);
    }
  };
  const api = useRef<AllowApi | null>(null);
  api.current ??= shellAllowApi();

  const track = (next: ApprovalProgress | undefined) => {
    latest.current = next;
    setProgress(next);
  };
  // The relay holds the approval: the list catches up (the candidacy leaves the pending ones). A failure is reported by the page's notifier.
  const catchUp = () => {
    if (latest.current?.approved === true) {
      void onRefresh?.('candidacies');
    }
  };
  const close = () => {
    if (selected !== null) {
      focus.leave(`Approve ${selected.name}`);
    }
    setSelected(null);
    catchUp();
  };
  const approve = (row: CandidacyTableRow) => {
    setProblem(null);
    if (running && selected !== null) {
      // ONE approval at a time: the timeline follows one candidacy, and a second signature would race the first one's delivery.
      setRefusal(`Approving ${selected.name} is still running: wait for it to finish before approving ${row.name}. Nothing was started for ${row.name}.`);
      return;
    }
    if (selected?.id === row.id && latest.current?.approved === true) {
      setRefusal(`${row.name} is already approved: close its panel (Close) to refresh the list.`);
      return;
    }
    setRefusal(null);
    // Another row whose panel was approved: the list catches up before the new panel takes the place.
    catchUp();
    track(undefined);
    setRejecting(null);
    setSelected(row);
  };
  const askReject = (row: CandidacyTableRow) => {
    if (running && selected?.id === row.id) {
      setRefusal(`Approving ${row.name} is still running: wait for it to finish before rejecting it.`);
      return;
    }
    setRefusal(null);
    setRejecting(row);
  };
  const reject = (row: CandidacyTableRow) => {
    if (onAction === undefined) {
      setProblem('Reject is not wired to this page: the module and the page are not the same version. Update the machine module (`app-core-cli update`), reload the page, or run `machine admin approve --reject` in a terminal.');
      return;
    }
    setProblem(null);
    // The name goes with the request: the route words its answer (the toast) with it instead of the id of the candidacy. It decides nothing.
    onAction('reject', row, { body: { name: row.name } });
  };

  const columns: Array<TableColumn<CandidacyTableRow>> = [
    ...COLUMNS_BASE,
    {
      key: '_actions',
      label: '',
      nowrap: true,
      render: (r) => (
        <HorizontalStack gap="gap-2" align="items-center" justify="justify-end">
          {r.canApprove && <ButtonAction label="Approve" ariaLabel={`Approve ${r.name}`} variant="primary" size="xs" onClick={() => approve(r)} />}
          {r.canDecide && <ButtonAction label="Reject" ariaLabel={`Reject ${r.name}`} variant="danger-outline" size="xs" onClick={() => askReject(r)} />}
        </HorizontalStack>
      ),
    },
  ];

  const failure = sourceErrors?.['candidacies'];
  // No candidacy: five steps to do that follow nobody say nothing. The timeline appears with the candidacy it follows.
  const steps = timeline === undefined || rows.length === 0 ? undefined : overlayApproval(timeline, progress);
  return (
    <FocusRoot ref={root} testId="candidacies-root">
    <HorizontalStack gap="gap-4" align="items-start">
      {steps !== undefined && steps.length > 0 && (
        <LabelledStack direction="block" width="rail">
          <VerticalTimeline steps={steps} ariaLabel="Approval steps" statusLabels={TIMELINE_STATUS_LABELS} />
        </LabelledStack>
      )}
      <LabelledStack grow gap="2">
        {problem !== null && <CommandNotice variant="danger" label={problem} />}
        {refusal !== null && <CommandNotice variant="danger" label={refusal} />}
        {failure !== undefined && <SourceFailureNotice source="candidacies" error={failure} onRefresh={onRefresh} />}
        {/* A failed load with nothing to show is the alert above, never the empty message (it would say "nothing pending"). */}
        {/* Nothing pending: a padded block that says it and names the next step (an empty table header says nothing, and its message is plain text: no command in monospace). */}
        {failure === undefined && rows.length === 0 && (
          <EmptyNote testId="empty-candidacies">
            <Text inlineCode text={emptyMessage} />
          </EmptyNote>
        )}
        {rows.length > 0 && (
          <DataTable<CandidacyTableRow>
            rows={rows}
            columns={columns}
            emptyMessage={emptyMessage}
            expansion={EXPANSION}
            renderNode={(_node, ctx) => <Markdown text={expansionText(ctx['row'] as CandidacyTableRow)} />}
          />
        )}
        {/* The approval and the confirmation of a rejection are regions of the page, under the table: nothing overlays the timeline, nothing is locked. */}
        {selected !== null && <ApproveCandidacyPanel key={selected.id} row={selected} api={api.current} onClose={close} onProgress={track} onRunning={onRunning} />}
        {rejecting !== null && (
          <RejectCandidacyConfirm
            name={rejecting.name}
            onCancel={() => {
              focus.leave(`Reject ${rejecting.name}`);
              setRejecting(null);
            }}
            onConfirm={() => {
              const row = rejecting;
              focus.leave(`Reject ${row.name}`);
              setRejecting(null);
              reject(row);
            }}
          />
        )}
        {approvalsProblem !== '' && <Notice variant="warning" label={approvalsProblem} />}
        {approvals.length > 0 && (
          <VerticalStack gap="gap-1">
            <CardTitle title="Security codes of recent approvals" />
            {approvals.map((a) => (
              <Collapsible key={a.uuid} title={`Show security code: ${a.name} (approved ${a.ageText} ago)`}>
                <SecurityCodeCompare code={a.code} name={a.name} />
              </Collapsible>
            ))}
          </VerticalStack>
        )}
      </LabelledStack>
    </HorizontalStack>
    </FocusRoot>
  );
}
