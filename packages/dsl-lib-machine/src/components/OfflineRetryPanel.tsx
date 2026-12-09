import React, { useRef, useState } from 'react';
import { ButtonAction, HorizontalStack, Notice, VerticalStack } from '@wadeck-app/dsl-ui';
import type { AllowApi, AllowResult } from '../lib/allowFlow.js';
import { outcomeOf } from '../lib/deliveryOutcome.js';
import { retryOfflineAllow, type OfflineRetryOutcome } from '../lib/offlineRetry.js';
import { OutcomeView } from './OutcomeDialog.js';

// "Retry delivery" of a policy Allow whose target was offline (#279): the daemon retained the signed policy in memory. Before any retry: the button. After one: the per-machine
// delivery list (the same view as the Approve of the Candidacies page): delivered ends the flow, still offline keeps the button with the daemon's wording, a restarted daemon
// (nothing retained) says so and offers the terminal command. Nothing is signed here: no passphrase.

export interface OfflineRetryPanelProps {
  api: AllowApi;
  result: AllowResult;
  /** The retained policy reached the machine: the card of the request ends as a delivered one. */
  onDelivered: () => void;
  /** Closes the card (the list has a Close). */
  onClose: () => void;
}

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function OfflineRetryPanel({ api, result, onDelivered, onClose }: OfflineRetryPanelProps) {
  const [last, setLast] = useState<OfflineRetryOutcome | undefined>(undefined);
  const [running, setRunning] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  // A second click while the first retry runs must not send twice (the button is disabled, this covers the render before it).
  const busy = useRef(false);

  // Asks the daemon; resolves with the answer (the list shows it), rejects with the sentence of whoever refused (the list or the button shows it).
  const ask = async (): Promise<void> => {
    if (busy.current) {
      return;
    }
    busy.current = true;
    try {
      const outcome = await retryOfflineAllow(api, result);
      setLast(outcome);
      if (outcome.kind === 'delivered') {
        onDelivered();
      }
    } finally {
      busy.current = false;
    }
  };

  if (last === undefined) {
    return (
      <VerticalStack gap="gap-1">
        <HorizontalStack gap="gap-2" align="items-center">
          <ButtonAction
            label="Retry delivery"
            variant="primary"
            size="sm"
            loading={running}
            disabled={running}
            onClick={() => {
              setRunning(true);
              setProblem(undefined);
              ask()
                .catch((e: unknown) => setProblem(errorText(e)))
                .finally(() => setRunning(false));
            }}
          />
        </HorizontalStack>
        {problem !== undefined && <Notice variant="danger" label={problem} />}
      </VerticalStack>
    );
  }

  if (last.kind === 'nothing-retained') {
    // The daemon forgot the policy: no Retry button (it would say the same again). The list offers the terminal command to copy.
    const machine = { uuid: result.target.uuid, name: result.target.name, state: 'offline' as const, code: 'unreachable', reason: 'signed and recorded here, not delivered yet', next: last.message };
    const distribution = { status: 'delivered' as const, machines: [machine], said: '', retryCommand: last.command ?? '' };
    return (
      <OutcomeView
        outcome={outcomeOf(distribution, false)}
        text={last.message}
        {...(last.command !== undefined ? { retryCommand: last.command } : {})}
        onClose={onClose}
        frame={(content, actions) => (
          <VerticalStack gap="gap-2">
            {content}
            <HorizontalStack gap="gap-2" justify="justify-end">{actions}</HorizontalStack>
          </VerticalStack>
        )}
      >
        <Notice variant="warning" label={last.message} />
      </OutcomeView>
    );
  }

  const stillOffline = last.kind === 'still-offline';
  return (
    <OutcomeView
      outcome={outcomeOf(last.distribution, stillOffline)}
      text={last.distribution.text}
      retryCommand={last.distribution.retryCommand}
      {...(stillOffline ? { onRetry: ask } : {})}
      onClose={onClose}
      frame={(content, actions) => (
        <VerticalStack gap="gap-2">
          {content}
          <HorizontalStack gap="gap-2" justify="justify-end">{actions}</HorizontalStack>
        </VerticalStack>
      )}
    />
  );
}
