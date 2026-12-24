import React, { useState } from 'react';
import { Text } from '@wadeck-app/dsl-ui';
import type { DeliveryFailureView } from '@wadeck-app/machine-core/src/deliveryFailure.js';
import { copyText, type CopyNote } from '../lib/clipboard.js';
import { DetailedNotice } from './DetailedNotice.js';

// The notice of the row of an Allow that was signed and whose delivery FAILED (not the offline result: that one has Retry delivery, RowDeliveryNotice): the line says the cause, the next step is
// the sentence under it, the button is the one that can work for this cause (machine-core deliveryFailure.ts, one table). No "See Details": the Details only repeat the technical cause.

export interface FailedDeliveryNoticeProps {
  view: DeliveryFailureView;
  /** The technical lines of the Details fold. */
  details: string[];
  /** "Reload and allow again": the person opens the Allow again (it reads the policy of the target first). */
  onAllowAgain: () => void;
  onDismiss: () => void;
}

export function FailedDeliveryNotice({ view, details, onAllowAgain, onDismiss }: FailedDeliveryNoticeProps) {
  const [note, setNote] = useState<CopyNote | undefined>(undefined);
  const { action } = view;
  if (action.kind === 'retry') {
    throw new Error('FailedDeliveryNotice cannot offer Retry delivery: it needs the policy the daemon kept, which only an offline result leaves (use RowDeliveryNotice)');
  }
  const button = action.kind === 'allow-again' ? { label: action.label, onClick: onAllowAgain } : { label: action.label, onClick: () => void copyText(action.command).then(setNote) };
  return (
    <>
      <DetailedNotice variant="warning" label={view.line} next={view.next} details={details.join('\n')} action={button} secondaryAction={{ label: 'Dismiss', onClick: onDismiss }} />
      {note !== undefined && <Text tone={note.ok ? 'success' : 'danger'} size="sm" text={note.text} />}
    </>
  );
}
