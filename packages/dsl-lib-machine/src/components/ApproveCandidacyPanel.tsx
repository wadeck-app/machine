import React from 'react';
import { ButtonAction, Spinner, VerticalStack } from '@wadeck-app/dsl-ui';
import type { AllowApi } from '../lib/allowFlow.js';
import type { ApprovalProgress } from '../lib/approvalTimeline.js';
import type { ApproveRow } from '../lib/approveFlow.js';
import { ApproveCandidacyDone } from './ApproveCandidacyDone.js';
import { ApproveCandidacyForm } from './ApproveCandidacyForm.js';
import { ApproveFrame } from './ApproveFrame.js';
import { AuditNoteLine } from './AuditNoteLine.js';
import { RefusalNotice } from './RefusalNotice.js';
import { useApproveCandidacy } from './useApproveCandidacy.js';

// The approval of ONE candidacy, INLINE on the Candidacies page (admin-ui.md, "Approve from the page"): what `machine admin approve <id>` does, with the admin passphrase and the
// unlocked key living ONLY in this page. It replaced a modal dialog: the page has a timeline that follows the approval, and a dialog laid over it hid what it was showing.
// This panel is a region of the page under the table: no overlay, no focus trap, no scroll lock, the rest of the page stays usable while it works.
//
// The passphrase is asked at EVERY approval (no unlock window, no holder), taken once from the field (which is emptied by the same call) and used for one unlock that signs the
// approval, the import for this machine and the documents for the other peers. It is never kept and never sent: only signed and sealed documents are posted.
//
// The timeline of the approval is the one of the PAGE (`onProgress`), never a second one here. This panel holds what the timeline cannot: the passphrase, the busy line, the
// result per machine (retry, copy of the command), and the security code with what to do with it. The code is NOT compared on this page: `machine join` asks for the comparison
// on the candidate machine, and that machine pins the admin key only after the person's own yes, so the page offers no button and records no answer.

export interface ApproveCandidacyPanelProps {
  row: ApproveRow;
  api: AllowApi;
  onClose: () => void;
  /**
   * What this page proves about the approval, step by step (the timeline lays it over the steps of the module). Called with `undefined` when a signature failed
   * and nothing is proven any more.
   */
  onProgress: (progress: ApprovalProgress | undefined) => void;
  /** True while the signature, the sending of the documents or a retry runs, false when it stops: the page refuses a second approval meanwhile. */
  onRunning: (running: boolean) => void;
}

export function ApproveCandidacyPanel({ row, api, onClose, onProgress, onRunning }: ApproveCandidacyPanelProps) {
  const flow = useApproveCandidacy({ row, api, onProgress, onRunning });
  const { phase } = flow;
  const title = `Approve ${row.name}?`;

  if (phase.kind === 'loading') {
    return (
      <ApproveFrame ref={flow.frame} row={row} title={title} footer={<ButtonAction label="Cancel" variant="secondary" onClick={onClose} />}>
        <Spinner size="sm" label="Checking the candidacy and the machines to inform..." />
      </ApproveFrame>
    );
  }
  if (phase.kind === 'refused') {
    return (
      <ApproveFrame ref={flow.frame} row={row} title={title} footer={<ButtonAction label="Close" variant="secondary" onClick={onClose} />}>
        <VerticalStack gap="gap-2">
          <RefusalNotice message={phase.message} />
          <AuditNoteLine note={phase.auditNote ?? null} />
        </VerticalStack>
      </ApproveFrame>
    );
  }
  if (phase.kind === 'done') {
    return <ApproveCandidacyDone row={row} result={phase.result} noCode={phase.noCode} keepProblem={flow.keepProblem} retryOf={(retry) => flow.retryOf(phase, retry)} frameRef={flow.frame} onClose={onClose} />;
  }
  return (
    <ApproveCandidacyForm
      row={row}
      title={title}
      context={phase.context}
      checked={phase.checked}
      hint={phase.hint}
      busy={phase.kind === 'signing'}
      delivering={flow.delivering}
      viaExtension={flow.viaExtension}
      extensionReady={flow.extensionReady}
      shown={flow.shown}
      localError={flow.localError}
      auditNote={flow.auditNote}
      passphraseRef={flow.passphrase}
      frameRef={flow.frame}
      onSubmit={flow.submit}
      onClose={onClose}
    />
  );
}
