import React from 'react';
import { Dialog } from '@wadeck-app/dsl-ui';
import type { DeliveryOutcome } from '../lib/deliveryOutcome.js';
import { OutcomeView } from './OutcomeView.js';

// The ONE result dialog of the actions that sign and send documents (approve, revoke, rename, network aliases; admin-ui.md, "Result and progress UX"): the title says the
// outcome, ONE sentence says what happened (coloured only when something needs attention), a plain list names ONLY the machines that need attention, and the footer is
// [Close] and, when the page can send the documents again, the primary [Retry delivery]. The raw report is behind "Details", only when the list has a line (it holds
// the causes). Nothing is signed here: no passphrase.
//
// `OutcomeView` (OutcomeView.tsx) is the same content and buttons with the frame left to the caller: the Dialog here, a panel of the page for the Approve of the Candidacies page (no overlay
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
