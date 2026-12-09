import React, { useRef, useState } from 'react';
import { Badge, ButtonAction, CodeBlock, Collapsible, Dialog, Notice, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import type { DeliveryOutcome } from '../lib/deliveryOutcome.js';
import { LabelledStack } from './forks/LabelledStack.js';

// The ONE result dialog of the actions that sign and send documents (approve, revoke, rename, network aliases; admin-ui.md, "Result and progress UX"): the title says the
// outcome, ONE sentence says what happened (coloured only when something needs attention), a plain list names ONLY the machines that need attention, and the footer is
// [Close] and, when the page can send the documents again, the primary [Retry delivery]. The raw report is behind "Details", only when the list has a line (it holds
// the causes). Nothing is signed here: no passphrase.
//
// `OutcomeView` is the same content and buttons with the frame left to the caller: the Dialog here, a panel of the page for the Approve of the Candidacies page (no overlay
// over a page that has a timeline).

export interface OutcomeDialogProps {
  /** The outcome in the title ("laptop revoked"). Plain text. */
  title: string;
  /** What the delivery says: lib/deliveryOutcome.ts. */
  outcome: DeliveryOutcome;
  /** The raw report of the CLI (without its repeated lines): shown behind "Details" when `outcome.showDetails`. */
  text: string;
  /** The terminal command that sends the documents again (it asks the admin passphrase). */
  retryCommand?: string;
  /** One clause that explains the command when it looks odd (`machine admin rename box box`): shown with it in the details. */
  commandNote?: string;
  /**
   * Sends the delivery again without the passphrase (the dialog then shows the new report). Resolves when the new report is shown; rejects with the sentence of whoever
   * refused, shown as an alert. Absent: no button (delivered, or nothing can be retried from the page).
   */
  onRetry?: () => Promise<void>;
  onClose: () => void;
  /** More of the result, between the list and the details (the security code of an approval). */
  children?: React.ReactNode;
}

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export interface OutcomeViewProps extends Omit<OutcomeDialogProps, 'title'> {
  /** Puts the content and the buttons in their frame (a Dialog, a panel). */
  frame: (content: React.ReactNode, actions: React.ReactNode) => React.ReactNode;
}

export function OutcomeDialog({ title, ...rest }: OutcomeDialogProps) {
  return (
    <OutcomeView
      {...rest}
      frame={(content, actions) => (
        <Dialog
          open
          title={title}
          size="lg"
          actions={actions}
          onOpenChange={(open) => {
            if (!open) {
              rest.onClose();
            }
          }}
        >
          {content}
        </Dialog>
      )}
    />
  );
}

export function OutcomeView({ outcome, text, retryCommand, commandNote, onRetry, onClose, children, frame }: OutcomeViewProps) {
  const [retrying, setRetrying] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [copyNote, setCopyNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  // A second click while the first retry runs must not send twice (the button is disabled, this covers the render before it).
  const running = useRef(false);

  const retry = async (): Promise<void> => {
    if (onRetry === undefined || running.current) {
      return;
    }
    running.current = true;
    setRetrying(true);
    setProblem(undefined);
    try {
      await onRetry();
    } catch (e) {
      setProblem(errorText(e));
    } finally {
      running.current = false;
      setRetrying(false);
    }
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

  const command = retryCommand !== undefined && retryCommand !== '' ? retryCommand : undefined;
  // Without a page retry the fix of the list IS the terminal command: the footer offers to copy it.
  const copyable = onRetry === undefined && outcome.showDetails ? outcome.attention.find((a) => a.command !== undefined)?.command : undefined;

  const actions = (
    <>
      <ButtonAction label="Close" variant="secondary" onClick={onClose} autoFocus />
      {copyable !== undefined && <ButtonAction label="Copy command" variant="neutral" onClick={() => void copy(copyable)} />}
      {onRetry !== undefined && <ButtonAction label="Retry delivery" variant="primary" loading={retrying} disabled={retrying} onClick={() => void retry()} />}
    </>
  );

  return <>{frame(
      <VerticalStack gap="gap-3">
        {outcome.tone === 'plain' ? <Text text={outcome.sentence} /> : <Notice variant={outcome.tone} label={outcome.sentence} />}
        {outcome.attention.length > 0 && (
          <LabelledStack as="ul" label="Machines that need attention" gap="1" textSm>
            {outcome.attention.map((a) => (
              <LabelledStack as="li" direction="block" key={`${a.machine}:${a.what}`} breakWords="words">
                {a.state === 'offline' && <Badge label="Offline" variant="warning" tone="subtle" size="sm" />}{a.state === 'offline' && ' '}
                <Text mono text={a.machine} />: {a.what}. <Text inlineCode text={a.fix} />
              </LabelledStack>
            ))}
          </LabelledStack>
        )}
        {problem !== undefined && <Notice variant="danger" label={problem} />}
        {copyNote !== undefined && <Text tone={copyNote.ok ? 'success' : 'danger'} size="sm" text={copyNote.text} />}
        {children}
        {outcome.showDetails && (
          <Collapsible title="Details">
            <VerticalStack gap="gap-2">
              <CodeBlock wrap copyable={false} ariaLabel="Raw report" text={text} />
              {onRetry !== undefined && command !== undefined && (
                <VerticalStack gap="gap-2">
                  <Text size="sm" text="If Retry delivery says the daemon holds nothing to send (it restarted), run this on this machine, in a terminal. It asks the admin passphrase and is safe to run again:" />
                  {/* `break-words`: the command breaks only when it is longer than the line (a long uuid), never because it could. */}
                  <LabelledStack direction="block" breakWords="words">
                    <Text mono size="sm" text={command} />
                  </LabelledStack>
                  {commandNote !== undefined && commandNote !== '' && (
                    <LabelledStack as="p" direction="block" breakWords="words" textSm muted>
                      <Text inlineCode text={commandNote} />
                    </LabelledStack>
                  )}
                  <LabelledStack direction="block">
                    <ButtonAction label="Copy command" variant="neutral" size="xs" onClick={() => void copy(command)} />
                  </LabelledStack>
                </VerticalStack>
              )}
            </VerticalStack>
          </Collapsible>
        )}
      </VerticalStack>,
    actions,
  )}</>;
}
