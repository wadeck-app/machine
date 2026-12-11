import React from 'react';
import { HorizontalStack, Notice, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import type { ApproveResult, ApproveRow } from '../lib/approveFlow.js';
import { canRetryFromPage, outcomeOf } from '../lib/deliveryOutcome.js';
import { ApproveFrame } from './ApproveFrame.js';
import { LabelledStack } from './forks/LabelledStack.js';
import { SecurityCodeCompare } from './forks/SecurityCodeCompare.js';
import { OutcomeView } from './OutcomeDialog.js';

/** Why the security code is shown but not to be compared yet while the documents are missing. */
const HELD_BACK = 'Comparing the codes waits until every machine has its documents.';

export interface ApproveCandidacyDoneProps {
  row: ApproveRow;
  result: ApproveResult;
  /** The machine already trusted the admin key: no code to compare. */
  noCode: boolean;
  /** Why the security code could not be kept for later (it is still on screen). */
  keepProblem: string | null;
  /** Builds the retry of the delivery for a result that allows it. */
  retryOf: (retryDelivery: NonNullable<ApproveResult['retryDelivery']>) => () => Promise<void>;
  frameRef: React.Ref<HTMLElement>;
  onClose: () => void;
}

/** The result of an approval: what was delivered to every machine (retry, copy of the command), and the security code with what to do with it. */
export function ApproveCandidacyDone({ row, result, noCode, keepProblem, retryOf, frameRef, onClose }: ApproveCandidacyDoneProps) {
  const { distribution } = result;
  // Some machine did not get its documents: comparing the codes now would be premature (the timeline keeps that step to do).
  const documentsMissing = distribution.status === 'partial' || distribution.status === 'failed';
  const onRetry = result.retryDelivery === undefined || !canRetryFromPage(distribution) ? undefined : retryOf(result.retryDelivery);
  return (
    <OutcomeView
      outcome={outcomeOf(distribution, onRetry !== undefined)}
      text={distribution.text}
      retryCommand={distribution.retryCommand}
      {...(onRetry === undefined ? {} : { onRetry })}
      onClose={onClose}
      frame={(content, actions) => (
        <ApproveFrame ref={frameRef} row={row} title={`${row.name} approved`} footer={<HorizontalStack gap="gap-2" justify="justify-end">{actions}</HorizontalStack>}>
          {content}
        </ApproveFrame>
      )}
    >
      {noCode ? (
        // Enrolled before: its admin key is already pinned, it prints no code and asks for no comparison.
        <Text text="No code to compare: this machine already trusts your admin key." />
      ) : (
        <VerticalStack gap="gap-2">
          <SecurityCodeCompare code={result.finalCode} name={row.name} {...(documentsMissing ? { heldBack: HELD_BACK } : {})} />
          {!documentsMissing && (
            <LabelledStack as="p" direction="block" breakWords="words" textSm>
              <Text inlineCode text={`Compare it with the code shown on ${row.name} and answer there: N if they differ, then run \`machine admin revoke ${row.name}\` on this machine.`} />
            </LabelledStack>
          )}
        </VerticalStack>
      )}
      {keepProblem !== null && <Notice variant="warning" label={keepProblem} />}
    </OutcomeView>
  );
}
