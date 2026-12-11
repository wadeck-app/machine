import React from 'react';
import { OutcomeDialog } from './OutcomeDialog.js';
import { canRetryFromPage, outcomeOf } from '../lib/deliveryOutcome.js';
import type { AliasesResult } from '../lib/aliasesFlow.js';

/** The outcome of a change of alias: what was kept, how the documents went, and the retry of a delivery that can be retried from the page. */
export function AliasesDoneDialog({ result, onRetried, onClose }: { result: AliasesResult; onRetried: (next: AliasesResult['distribution']) => void; onClose: () => void }) {
  const { distribution } = result;
  const retryDelivery = result.retryDelivery;
  const onRetry =
    retryDelivery === undefined || !canRetryFromPage(distribution)
      ? undefined
      : async () => {
          onRetried(await retryDelivery());
        };
  return (
    <OutcomeDialog
      title={`Network alias ${result.alias} ${result.action === 'set' ? 'set' : 'removed'}`}
      outcome={outcomeOf(distribution, onRetry !== undefined)}
      text={distribution.text}
      retryCommand={distribution.retryCommand}
      {...(onRetry === undefined ? {} : { onRetry })}
      onClose={onClose}
    />
  );
}
