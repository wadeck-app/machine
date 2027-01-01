import React from 'react';
import { Notice, Text } from '@wadeck-app/dsl-ui';
import type { AllowApi, AllowResult } from '../lib/allowFlow.js';
import { outcomeOf } from '../lib/deliveryOutcome.js';
import { offlineDetails, offlineFailure, offlineLine } from '../lib/deliverySummary.js';
import { DetailedNotice } from './DetailedNotice.js';
import { useOfflineRetry } from './useOfflineRetry.js';
import { useWakingText } from './useWakingText.js';

// The notice of the row of an Allow that was signed but not delivered (variant B of the Requests page, #334): ONE plain line ("thinkcentre is offline: signed, not delivered"), the button
// Retry delivery, Dismiss, and everything technical (the cause, the address, the exact command, the policy version, `machine allowed <name>`) in the Details fold, once. Still offline after
// a retry: the same line says "still offline". A restarted daemon (nothing retained): the line says so, the command is in Details and Copy command replaces Retry delivery. Nothing is
// signed here: no passphrase.

export interface RowDeliveryNoticeProps {
  api: AllowApi;
  result: AllowResult;
  /** The retained policy reached the machine and nothing else needs attention: the owner lets the row leave. */
  onDelivered: () => void;
  onDismiss: () => void;
}

export function RowDeliveryNotice({ api, result, onDelivered, onDismiss }: RowDeliveryNoticeProps) {
  const name = result.target.name;
  const { last, running, problem, copyNote, retry, copy } = useOfflineRetry(api, result, (outcome) => {
    // Delivered, but the answer holds something else to look at: the row stays (the Details say what), nothing is hidden.
    if (outcomeOf(outcome.distribution, false).attention.length === 0) {
      onDelivered();
    }
  });
  const dismiss = { label: 'Dismiss', onClick: onDismiss };
  const waking = useWakingText();

  if (last?.kind === 'delivered') {
    const attention = outcomeOf(last.distribution, false).attention;
    if (attention.length > 0) {
      return <DetailedNotice variant="warning" label={`${name} took the policy, but something needs attention.`} details={attention.map((a) => `${a.machine} ${a.what}. ${a.fix}`).join('\n')} secondaryAction={dismiss} />;
    }
    return <Notice variant="success" label={`${name} took the policy.`} />;
  }

  const restarted = last?.kind === 'nothing-retained';
  // The command of the Allow, else the one the daemon names in its own sentence ("Run `...` in a terminal"): never invented.
  const command = restarted ? (last.command ?? /Run `([^`]+)`/.exec(last.message)?.[1]) : undefined;
  const line = restarted ? `${name} is offline and the daemon restarted: nothing to send again.` : offlineLine(result, last?.kind === 'still-offline');
  const details = [...offlineDetails(result), ...(restarted ? [last.message, ...(command !== undefined ? [command] : [])] : [])];
  const action = restarted ? (command !== undefined ? { label: 'Copy command', onClick: () => void copy(command) } : undefined) : { label: 'Retry delivery', onClick: retry, disabled: running, loading: running };

  return (
    <>
      <DetailedNotice variant="warning" label={line} {...(!restarted ? { next: offlineFailure(result).next } : {})} details={details.join('\n')} {...(action !== undefined ? { action } : {})} secondaryAction={dismiss} />
      {running && waking !== undefined && <Notice variant="default" label={waking} />}
      {problem !== undefined && <Notice variant="danger" label={problem} />}
      {copyNote !== undefined && <Text tone={copyNote.ok ? 'success' : 'danger'} size="sm" text={copyNote.text} />}
    </>
  );
}
