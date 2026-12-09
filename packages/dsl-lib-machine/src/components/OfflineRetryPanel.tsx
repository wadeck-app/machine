import React, { useRef, useState } from 'react';
import { Badge, ButtonAction, HorizontalStack, Notice, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import type { AllowApi, AllowResult } from '../lib/allowFlow.js';
import { outcomeOf } from '../lib/deliveryOutcome.js';
import { retryOfflineAllow, type OfflineRetryOutcome } from '../lib/offlineRetry.js';
import { OutcomeView } from './OutcomeDialog.js';
import { LabelledStack } from './forks/LabelledStack.js';

// "Retry delivery" of a policy Allow whose target was offline (#279): the daemon retained the signed policy in memory. ONE notice says the fact and the fix (what is wrong,
// what to do), ONE row names the machine with the Offline Badge and holds the buttons. Still offline after a retry: the same notice says "still offline" (the fact is never
// stated twice). A restarted daemon (nothing retained): the notice says so, the terminal command is shown with a Copy command button. Nothing is signed here: no passphrase.

export interface OfflineRetryPanelProps {
  api: AllowApi;
  result: AllowResult;
  /** The retained policy reached the machine: the card of the request ends as a delivered one. */
  onDelivered: () => void;
  /** Closes the card. */
  onClose: () => void;
}

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function OfflineRetryPanel({ api, result, onDelivered, onClose }: OfflineRetryPanelProps) {
  const [last, setLast] = useState<OfflineRetryOutcome | undefined>(undefined);
  const [running, setRunning] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [copyNote, setCopyNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  // A second click while the first retry runs must not send twice (the button is disabled, this covers the render before it).
  const busy = useRef(false);
  const name = result.target.name;

  const retry = (): void => {
    if (busy.current) {
      return;
    }
    busy.current = true;
    setRunning(true);
    setProblem(undefined);
    retryOfflineAllow(api, result)
      .then((outcome) => {
        setLast(outcome);
        if (outcome.kind === 'delivered') {
          onDelivered();
        }
      })
      .catch((e: unknown) => setProblem(errorText(e)))
      .finally(() => {
        busy.current = false;
        setRunning(false);
      });
  };

  const copy = async (command: string): Promise<void> => {
    try {
      if (navigator.clipboard === undefined) {
        throw new Error('this browser gives the page no clipboard');
      }
      await navigator.clipboard.writeText(command);
      setCopyNote({ ok: true, text: 'Command copied.' });
    } catch (e) {
      setCopyNote({ ok: false, text: `Could not copy (${errorText(e)}): select the command and copy it by hand.` });
    }
  };

  const frame = (content: React.ReactNode, actions: React.ReactNode) => (
    <VerticalStack gap="gap-2">
      {content}
      <HorizontalStack gap="gap-2" justify="justify-end">{actions}</HorizontalStack>
    </VerticalStack>
  );

  if (last?.kind === 'delivered') {
    const outcome = outcomeOf(last.distribution, false);
    if (outcome.attention.length > 0) {
      // Something else needs attention in the answer: the list of the result view says it, never hidden.
      return <OutcomeView outcome={outcome} text={last.distribution.text} retryCommand={last.distribution.retryCommand} onClose={onClose} frame={frame} />;
    }
    return <Notice variant="success" label={`${name} took the policy.`} />;
  }

  const restarted = last?.kind === 'nothing-retained';
  // The command of the Allow, else the one the daemon names in its own sentence ("Run `...` in a terminal"): never invented.
  const command = restarted ? (last.command ?? /Run `([^`]+)`/.exec(last.message)?.[1]) : undefined;
  const cause = result.fallback?.cause;
  const where = `${name} is ${last?.kind === 'still-offline' ? 'still ' : ''}offline${cause !== undefined && cause !== '' ? ` (${cause})` : ''}`;
  const sentence = restarted
    ? `${where}, and the daemon restarted: it holds nothing to send again. The policy is signed and recorded here.${command !== undefined ? ' Run this in a terminal, it asks the admin passphrase:' : ` ${last.message}`}`
    : `${where}: the policy is signed and recorded here, not delivered yet. Press Retry delivery once it is online.`;

  return (
    <VerticalStack gap="gap-2">
      <Notice variant="warning" label={sentence} />
      {command !== undefined && (
        <LabelledStack direction="block" breakWords="words">
          <Text mono size="sm" text={command} />
        </LabelledStack>
      )}
      <HorizontalStack gap="gap-2" align="items-center" justify="justify-between">
        <HorizontalStack gap="gap-2" align="items-center">
          <Badge label="Offline" variant="warning" tone="subtle" size="sm" />
          <Text mono text={name} />
        </HorizontalStack>
        <HorizontalStack gap="gap-2" align="items-center">
          <ButtonAction label="Close" variant="secondary" size="sm" onClick={onClose} />
          {restarted ? (
            command !== undefined && <ButtonAction label="Copy command" variant="neutral" size="sm" onClick={() => void copy(command)} />
          ) : (
            <ButtonAction label="Retry delivery" variant="primary" size="sm" loading={running} disabled={running} onClick={retry} />
          )}
        </HorizontalStack>
      </HorizontalStack>
      {problem !== undefined && <Notice variant="danger" label={problem} />}
      {copyNote !== undefined && <Text tone={copyNote.ok ? 'success' : 'danger'} size="sm" text={copyNote.text} />}
    </VerticalStack>
  );
}
