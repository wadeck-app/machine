import React from 'react';
import { HorizontalStack, VerticalStack, VerticalTimeline, type TimelineStatus } from '@wadeck-app/dsl-ui';
import { stepsOf, type ProgressRecord, type StepState } from '../lib/allowProgress.js';
import { deliverySummary } from '../lib/deliverySummary.js';
import { MachineText } from './MachineText.js';
import { STATE_WORDS } from './AllowProgress.js';

// The content of the Details disclosure of a request: the vertical steps (state in words) and the long explanation of the delivery. What the row above the
// stepper already says (the outcome, the cause of a failure) is NOT said again here. The timeline is a polite live region: a change of step is announced.

const TIMELINE_STATUS: Record<StepState, TimelineStatus> = { done: 'done', active: 'current', pending: 'todo', failed: 'failed', skipped: 'skipped' };

// The words of the states are the ones of the progress bar of the card (STATE_WORDS), not the default ones of the timeline.
const STATUS_LABELS: Record<TimelineStatus, string> = { done: STATE_WORDS.done, current: STATE_WORDS.active, todo: STATE_WORDS.pending, failed: STATE_WORDS.failed, skipped: STATE_WORDS.skipped, unrecorded: 'not recorded' };

export interface AllowProgressDetailsProps {
  record: ProgressRecord;
  /** The card already says what is wrong and what to do (the offline panel): the long explanation of the delivery is not repeated. */
  fixSaid?: boolean;
}

export function AllowProgressDetails({ record, fixSaid = false }: AllowProgressDetailsProps) {
  const steps = stepsOf(record, 0);
  const names = [record.machineName];
  // An OFFLINE target: the steps are "signed", then three that are not needed: nothing to follow, so no timeline.
  const offline = record.result !== undefined && record.result.delivery === 'offline';
  const explanation = record.result !== undefined && !(offline && fixSaid) ? deliverySummary(record.result).explanation : undefined;
  return (
    <VerticalStack gap="gap-1">
      {!offline && (
      <HorizontalStack data-testid="allow-progress-steps" align="items-start">
        {/* `title` is the accessible name and the announcement; `titleContent` shows the machine names in monospace. The detail of a FAILED step is the cause the row shows: not repeated here. */}
        <VerticalTimeline
          live
          ariaLabel="Steps of the request"
          statusLabels={STATUS_LABELS}
          steps={steps.map((s) => ({
            id: s.id,
            title: s.label,
            titleContent: <MachineText text={s.label} names={names} />,
            status: TIMELINE_STATUS[s.state],
            ...(s.detail !== undefined && s.state !== 'failed' ? { description: s.detail } : {}),
          }))}
        />
      </HorizontalStack>
      )}
      {/* Always on the page: a live region added together with its text is often not announced. Empty while there is no error. */}
      <MachineText live size="xs" tone="muted" text={record.pollError !== undefined && !record.timedOut && record.finishedAt === undefined ? `The page could not ask ${record.machineName} just now (${record.pollError}); it asks again.` : ''} names={names} />
      {record.signedSummary !== undefined && <HorizontalStack data-testid="signed-summary"><MachineText size="xs" text={`Signed: ${record.signedSummary.full}`} names={names} /></HorizontalStack>}
      {explanation !== undefined && <MachineText size="xs" tone="muted" text={explanation} names={names} />}
      {record.result !== undefined && <MachineText size="xs" tone="muted" text={`Policy version ${record.result.version}. \`machine allowed ${record.result.target.name}\` lists it.`} names={[record.result.target.name]} />}
    </VerticalStack>
  );
}
