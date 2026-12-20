import React from 'react';
import { ButtonAction, HorizontalStack, Notice, VerticalStack } from '@wadeck-app/dsl-ui';
import type { AllowApi, AllowResult } from '../lib/allowFlow.js';
import { noticeRecipientsText, prunedMore, prunedText } from '../lib/allowFlow.js';
import type { ProgressRecord } from '../lib/allowProgress.js';
import type { AllowSet, MarkOutcome } from '../lib/allowSetFlow.js';
import { setAllowWhat } from '../lib/allowSetText.js';
import { RequestProgressCard } from './RequestProgressCard.js';

export interface AllowSetProgressProps {
  set: AllowSet;
  /** How many entries were ticked (what the signed policy allows). */
  pickedCount: number;
  /** How many definitions were ticked (alone or with the entries that use them): signed in the same policy. */
  aliasCount?: number;
  record: ProgressRecord;
  now: number;
  api: AllowApi;
  /** What the daemon answered to the Allow: its warnings and the entries it dropped. Absent until the answer comes. */
  outcomeResult: AllowResult | null;
  mark: MarkOutcome;
  marking: boolean;
  onMarkAgain: () => void;
  onDelivered: () => void;
  onRetry: () => void;
  onDismiss: () => void;
}

/** After the signature the card of a set is its progress (the same card as a held request), then the line of the marking of the entries that were not ticked. */
export function AllowSetProgress({ set, pickedCount, aliasCount = 0, record, now, api, outcomeResult, mark, marking, onMarkAgain, onDelivered, onRetry, onDismiss }: AllowSetProgressProps) {
  const warning = outcomeResult === null ? '' : noticeRecipientsText(outcomeResult).replace(/^ \[warn\] /, '');
  const info = outcomeResult === null ? '' : prunedText(outcomeResult);
  const infoMore = outcomeResult === null ? undefined : prunedMore(outcomeResult);
  return (
    <>
      <RequestProgressCard
        row={{ id: set.id, command: pickedCount === 0 ? `Allow ${setAllowWhat(0, aliasCount)} of "${set.name}"` : `Allow ${pickedCount} of ${set.entries.length} entries${aliasCount > 0 ? ` and ${setAllowWhat(0, aliasCount)}` : ''} of "${set.name}"` }}
        label={`Set ${set.name}`}
        record={record}
        now={now}
        canRetry
        api={api}
        onDelivered={onDelivered}
        {...(warning !== '' ? { warning } : {})}
        {...(info !== '' ? { info } : {})}
        {...(infoMore !== undefined ? { infoMore } : {})}
        onRetry={onRetry}
        onDismiss={onDismiss}
      />
      {mark.status === 'failed' && (
        <HorizontalStack as="li" wrap align="items-center" gap="gap-2" ariaLabel={`Mark of set ${set.name}`}>
          <Notice variant="warning" label={mark.message} />
          <ButtonAction label="Mark again" variant="secondary" size="sm" disabled={marking} onClick={onMarkAgain} />
        </HorizontalStack>
      )}
      {mark.status === 'marked' && (
        <VerticalStack gap="gap-0" as="li" ariaLabel={`Mark of set ${set.name}`}>
          <Notice variant="info" label={`Entries ${mark.declined.join(', ')} were not ticked: ${set.peerText} reads them declined.`} />
        </VerticalStack>
      )}
    </>
  );
}
