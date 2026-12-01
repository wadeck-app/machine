import React, { useEffect, useRef, useState } from 'react';
import { Notice, Text } from '@wadeck-app/dsl-ui';
import { readAdminKeyHint, type AllowApi } from '../lib/allowFlow.js';
import type { ApprovalProgress } from '../lib/approvalTimeline.js';
import { checkApprovable, loadApproveContext, recordApprovalCode, signAndApprove, VALID_FOR_DAYS, type Approvable, type ApproveContext, type ApproveResult, type ApproveRow } from '../lib/approveFlow.js';
import { canRetryFromPage, outcomeOf } from '../lib/deliveryOutcome.js';
import { CommandNotice } from './CommandNotice.js';
import { auditNoteOf, reportAdminFailure, type AuditNote } from '../lib/adminFailure.js';
import { ConfirmSignModal } from './ConfirmSignModal.js';
import { OutcomeDialog } from './OutcomeDialog.js';
import { SecurityCodeCompare } from './SecurityCodeCompare.js';

// The confirmation of ONE approval (admin-ui.md, "Approve from the page"): what `machine admin approve <id>` does, with the admin passphrase and the unlocked key
// living ONLY in this page. The passphrase is asked at EVERY approval (ConfirmSignModal `askEveryTime`: no unlock window), taken once, and used for one unlock that
// signs the approval, the import for this machine and the documents for the other peers. It is never kept and never sent: only signed and sealed documents are posted.
//
// The form is one help sentence and the passphrase field, from the start: one click signs. The timeline of the approval is the one of the PAGE (`onProgress`), never a
// second one in the dialog. The result stays in the same dialog (retry, the answer about the codes and the kept-code problem live here): the shared OutcomeDialog (one
// sentence, only the machines that need attention, "Retry delivery"), then the security code with its buttons.

type Phase =
  | { kind: 'loading' }
  | { kind: 'refused'; message: string; auditNote?: AuditNote }
  | { kind: 'ready'; context: ApproveContext; checked: Approvable; hint: string | undefined }
  | { kind: 'signing'; context: ApproveContext; checked: Approvable; hint: string | undefined }
  | { kind: 'done'; context: ApproveContext; result: ApproveResult; noCode: boolean };

export interface ApproveCandidacyDialogProps {
  row: ApproveRow;
  api: AllowApi;
  onClose: () => void;
  /**
   * What this page proves about the approval, step by step (the timeline lays it over the steps of the module). Called with `undefined` when a signature failed
   * and nothing is proven any more.
   */
  onProgress: (progress: ApprovalProgress | undefined) => void;
}

/** Why the comparison of the codes is not offered while the documents are missing. */
const HELD_BACK = 'Comparing the codes waits until every machine has its documents.';

export function ApproveCandidacyDialog({ row, api, onClose, onProgress }: ApproveCandidacyDialogProps) {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [error, setError] = useState<string | null>(null);
  // Whether the failure shown in `error` was recorded in the audit log (decision 125).
  const [auditNote, setAuditNote] = useState<AuditNote | null>(null);
  const [codes, setCodes] = useState<'match' | 'differ' | undefined>(undefined);
  // The relay holds the approval: the documents are being delivered.
  const [delivering, setDelivering] = useState(false);
  // Why the security code could not be kept for later (it is still on screen).
  const [keepProblem, setKeepProblem] = useState<string | null>(null);
  const mounted = useRef(true);
  const progress = useRef<ApprovalProgress | undefined>(undefined);

  const report = (next: ApprovalProgress | undefined) => {
    progress.current = next;
    onProgress(next);
  };

  useEffect(() => {
    mounted.current = true;
    (async () => {
      try {
        const context = await loadApproveContext(api, row);
        const checked = await checkApprovable(row, context);
        // The hint of the key is stored in clear: read it now, so it is on screen before the passphrase is typed (a damaged key file stops here, with its fix).
        const hint = await readAdminKeyHint(api);
        if (mounted.current) {
          setPhase({ kind: 'ready', context, checked, hint });
        }
      } catch (e) {
        // Refused before any signature (the machine, the context, the key file): ONE audit line (decision 125), and the dialog says so.
        const note = await reportAdminFailure(api, { action: 'approve', target: { ...(row.uuid !== undefined ? { uuid: row.uuid } : {}), name: row.name } }, e, 'derive');
        if (mounted.current) {
          setPhase({ kind: 'refused', message: (e as Error).message, ...(note !== undefined ? { auditNote: note } : {}) });
        }
      }
    })();
    return () => {
      mounted.current = false;
    };
  }, [api, row]);

  const title = `Approve ${row.name}?`;

  const confirm = (take: () => string | null) => {
    if (phase.kind !== 'ready') {
      return;
    }
    const { context, checked, hint } = phase;
    // The passphrase is a local variable of this call: read and cleared from the field at once, never stored, never passed anywhere but the signature.
    let passphrase = take();
    if (passphrase === null) {
      setError('The admin passphrase is asked at every approval: type it. Nothing was signed.');
      return;
    }
    setError(null);
    setKeepProblem(null);
    setDelivering(false);
    setPhase({ kind: 'signing', context, checked, hint });
    const candidate = { name: row.name, uuid: row.uuid as string };
    report({ candidate, signed: true, approved: false, selfApproval: checked.selfApproval, noCode: checked.noCode });
    signAndApprove(api, context, row, passphrase, Math.floor(Date.now() / 1000), {
      // The signature is made and the key is locked: what follows is the backend, the relay and the daemon.
      onSigned: () => {
        if (mounted.current) {
          setDelivering(true);
        }
      },
      onApproved: (code) => {
        report({ candidate, signed: true, approved: true, selfApproval: checked.selfApproval, noCode: checked.noCode });
        // The relay purges the random of an approved candidacy: the code cannot be recomputed later, so it is kept now (a public reminder). A failure is said, not hidden.
        if (checked.noCode) {
          return;
        }
        recordApprovalCode(api, candidate, code).catch((e: unknown) => {
          if (mounted.current) {
            setKeepProblem((e as Error).message);
          }
        });
      },
    }).then(
      (result) => {
        passphrase = '';
        report({ candidate, signed: true, approved: true, selfApproval: checked.selfApproval, noCode: checked.noCode, delivery: result.distribution.status, waiting: result.distribution.waiting });
        if (mounted.current) {
          setPhase({ kind: 'done', context, result, noCode: checked.noCode });
        }
      },
      (e: unknown) => {
        passphrase = '';
        // Nothing was approved (the error says whether the backend or the signature stopped it): the timeline goes back to what the module computed, unless the relay holds the approval.
        if (progress.current?.approved !== true) {
          report(undefined);
        }
        if (mounted.current) {
          setError((e as Error).message);
          setAuditNote(auditNoteOf(e) ?? null);
          setDelivering(false);
          setPhase({ kind: 'ready', context, checked, hint });
        }
      },
    );
  };

  if (phase.kind === 'loading') {
    return <ConfirmSignModal title={title} details={[]} warning="" needsPassphrase={false} confirmLabel="" onConfirm={() => undefined} onCancel={onClose} notes={['Checking the candidacy and the machines to inform...']} />;
  }
  if (phase.kind === 'refused') {
    return <ConfirmSignModal title={title} details={[]} warning="" needsPassphrase={false} confirmLabel="" error={phase.message} errorNote={phase.auditNote ?? null} onConfirm={() => undefined} onCancel={onClose} />;
  }

  if (phase.kind === 'done') {
    const { distribution } = phase.result;
    // Some machine did not get its documents: comparing the codes now would be premature (the timeline keeps that step to do).
    const documentsMissing = distribution.status === 'partial' || distribution.status === 'failed';
    // Sends the documents again (no passphrase, nothing signed): the dialog shows the new report and the timeline follows it.
    const retryDelivery = phase.result.retryDelivery;
    const onRetry = retryDelivery === undefined || !canRetryFromPage(distribution)
      ? undefined
      : async () => {
          const next = await retryDelivery();
          if (progress.current !== undefined) {
            report({ ...progress.current, delivery: next.status, waiting: next.waiting });
          }
          if (mounted.current) {
            setPhase({ ...phase, result: { ...phase.result, distribution: next } });
          }
        };
    const answer = (value: 'match' | 'differ') => {
      setCodes(value);
      if (progress.current !== undefined) {
        report({ ...progress.current, codes: value });
      }
    };
    return (
      <OutcomeDialog
        title={`${row.name} approved`}
        outcome={outcomeOf(distribution, onRetry !== undefined)}
        text={distribution.text}
        retryCommand={distribution.retryCommand}
        {...(onRetry === undefined ? {} : { onRetry })}
        onClose={onClose}
      >
        {phase.noCode ? (
          // Enrolled before: its admin key is already pinned there, it prints no code and asks for no comparison.
          <Text text="No code to compare: this machine already trusts your admin key." />
        ) : (
          <SecurityCodeCompare code={phase.result.finalCode} name={row.name} answered={codes !== undefined} onMatch={() => answer('match')} onDiffer={() => answer('differ')} {...(documentsMissing ? { heldBack: HELD_BACK } : {})} />
        )}
        {codes === 'match' && (
          <p className="m-0 break-words text-sm">
            <Text inlineCode text={`Comparison recorded on this page. The decisive confirmation is still to be made on ${row.name}: \`machine join\` there asks you to confirm its code.`} />
          </p>
        )}
        {codes === 'differ' && <CommandNotice variant="danger" label={`Codes differ: do NOT use "${row.name}". Run \`machine admin revoke ${row.name}\` now, then reject the candidate and look for who sits between the machines.`} />}
        {keepProblem !== null && <Notice variant="warning" label={keepProblem} />}
      </OutcomeDialog>
    );
  }

  const { checked, hint } = phase;
  const inform = checked.peersToInform.map((p) => p.name);
  const who = inform.length === 0 ? ['this machine will trust it', 'it stops'] : [`this machine and ${inform.join(', ')} will trust it`, 'they stop'];
  return (
    <ConfirmSignModal
      title={title}
      details={[]}
      warning=""
      confirmLabel="Sign and approve"
      busy={phase.kind === 'signing'}
      busyLabel={delivering ? 'Sending the documents...' : 'Signing...'}
      error={error}
      errorNote={error === null ? null : auditNote}
      hint={hint ?? null}
      askEveryTime
      onConfirm={confirm}
      onCancel={onClose}
    >
      {/* Plain text, not a Notice: it is a help line, and a Notice of this length offers a "Show more" that hides nothing. */}
      <Text size="sm" text={`Enrolls ${row.name} for ${VALID_FOR_DAYS} days: ${who[0]}. After that ${who[1]} trusting it until you approve it again.`} />
      {checked.warnings.map((w) => (
        <Notice key={w} variant="warning" label={w} />
      ))}
    </ConfirmSignModal>
  );
}
