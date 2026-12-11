import React, { useEffect, useRef, useState } from 'react';
import { ButtonAction, Card, FieldSecret, HorizontalStack, Notice, Spinner, Text, VerticalStack, type FieldSecretHandle } from '@wadeck-app/dsl-ui';
import { readAdminKeyHint, type AllowApi } from '../lib/allowFlow.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { ExtensionSignRow } from './ExtensionSignRow.js';
import { useSignerRoute } from './useSignerRoute.js';
import type { ApprovalProgress } from '../lib/approvalTimeline.js';
import { checkApprovable, loadApproveContext, recordApprovalCode, signAndApprove, validitySentence, type Approvable, type ApproveContext, type ApproveResult, type ApproveRow } from '../lib/approveFlow.js';
import { canRetryFromPage, outcomeOf } from '../lib/deliveryOutcome.js';
import { hintHelpText } from '../lib/passphraseHint.js';
import { auditNoteOf, reportAdminFailure, type AuditNote } from '../lib/adminFailure.js';
import { AuditNoteLine } from './AuditNoteLine.js';
import { OutcomeView } from './OutcomeDialog.js';
import { SecurityCodeCompare } from './forks/SecurityCodeCompare.js';
import { CardTitle } from './forks/CardTitle.js';
import { FocusRoot } from './forks/FocusRoot.js';
import { HiddenUsername } from './forks/HiddenUsername.js';
import { LabelledStack } from './forks/LabelledStack.js';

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

type Phase =
  | { kind: 'loading' }
  | { kind: 'refused'; message: string; auditNote?: AuditNote }
  | { kind: 'ready'; context: ApproveContext; checked: Approvable; hint: string | undefined }
  | { kind: 'signing'; context: ApproveContext; checked: Approvable; hint: string | undefined }
  | { kind: 'done'; context: ApproveContext; result: ApproveResult; noCode: boolean };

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

/** Why the security code is shown but not to be compared yet while the documents are missing. */
const HELD_BACK = 'Comparing the codes waits until every machine has its documents.';

/** What the core says when the key cannot be unlocked (machine-webcrypto adminKey.ts): the same message for a wrong passphrase and a damaged file. */
const WRONG_PASSPHRASE = /wrong passphrase or damaged key file/;

/** A wrong passphrase says what to do first (nothing was signed, retype), the message of the core follows as the detail. */
const shownMessage = (message: string): string => (WRONG_PASSPHRASE.test(message) ? `Nothing was signed. Retype the passphrase. Detail: ${message}` : message);

/** The form the footer button belongs to (HTML `form` attribute). */
const FORM_ID = 'approve-candidacy-form';

/** The frame of every phase: a named region of the page, one card with the title and, in its footer, the buttons. */
const Frame = React.forwardRef<HTMLElement, { row: ApproveRow; title: string; footer?: React.ReactNode; children: React.ReactNode }>(function Frame({ row, title, footer, children }, ref) {
  return (
    <FocusRoot ref={ref} as="section" label={`Approval of ${row.name}`}>
      <Card padding="md" header={<CardTitle title={title} />} {...(footer === undefined ? {} : { footer })}>
        {children}
      </Card>
    </FocusRoot>
  );
});

export function ApproveCandidacyPanel({ row, api, onClose, onProgress, onRunning }: ApproveCandidacyPanelProps) {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  // `signOnlyWithExtension` ON: the passphrase is never typed in this page; the approval and the distribution are built inside the extension (E4), behind its window: no field, the state of the extension instead.
  const route = useSignerRoute();
  const viaExtension = route.enabled;
  const extensionReady = viaExtension && route.detection?.state === 'present' && route.detection.status?.paired !== false;
  useEffect(() => {
    if (viaExtension && route.detection === null && !route.checking) void signerRoute.check();
  }, [viaExtension, route.detection, route.checking]);
  const [error, setError] = useState<string | null>(null);
  // An empty field: said by the form itself, before anything is read or signed.
  const [localError, setLocalError] = useState<string | null>(null);
  // Whether the failure shown in `error` was recorded in the audit log (decision 125).
  const [auditNote, setAuditNote] = useState<AuditNote | null>(null);
  // The relay holds the approval: the documents are being delivered.
  const [delivering, setDelivering] = useState(false);
  // Why the security code could not be kept for later (it is still on screen).
  const [keepProblem, setKeepProblem] = useState<string | null>(null);
  const mounted = useRef(true);
  const progress = useRef<ApprovalProgress | undefined>(undefined);
  const passphrase = useRef<FieldSecretHandle>(null);
  const frame = useRef<HTMLElement>(null);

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
        // Refused before any signature (the machine, the context, the key file): ONE audit line (decision 125), and the panel says so.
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

  const shown = localError ?? error;
  // The passphrase is asked here: the focus goes to the field when the form is usable (the person pressed Approve in a row, maybe far above) and again after an error.
  useEffect(() => {
    if (phase.kind === 'ready' && !viaExtension) {
      passphrase.current?.focus();
    }
  }, [phase.kind, shown, viaExtension]);

  // The form leaves the page when the result (or a refusal) replaces it: the focus goes to the region itself (its name is read, Enter presses nothing), never to the page body.
  useEffect(() => {
    if (phase.kind === 'done' || phase.kind === 'refused') {
      frame.current?.focus();
    }
  }, [phase.kind]);

  const confirm = (take: () => string | null) => {
    if (phase.kind !== 'ready') {
      return;
    }
    const { context, checked, hint } = phase;
    // The passphrase is a local variable of this call: read and cleared from the field at once, never stored, never passed anywhere but the signature.
    let secret = take();
    setError(null);
    setKeepProblem(null);
    setDelivering(false);
    setPhase({ kind: 'signing', context, checked, hint });
    onRunning(true);
    const candidate = { name: row.name, uuid: row.uuid as string };
    report({ candidate, signed: true, approved: false, selfApproval: checked.selfApproval, noCode: checked.noCode });
    signAndApprove(api, context, row, secret, Math.floor(Date.now() / 1000), {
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
        secret = '';
        report({ candidate, signed: true, approved: true, selfApproval: checked.selfApproval, noCode: checked.noCode, delivery: result.distribution.status, waiting: result.distribution.waiting });
        onRunning(false);
        if (mounted.current) {
          setPhase({ kind: 'done', context, result, noCode: checked.noCode });
        }
      },
      (e: unknown) => {
        secret = '';
        // Nothing was approved (the error says whether the backend or the signature stopped it): the timeline goes back to what the module computed, unless the relay holds the approval.
        if (progress.current?.approved !== true) {
          report(undefined);
        }
        onRunning(false);
        if (mounted.current) {
          setError((e as Error).message);
          setAuditNote(auditNoteOf(e) ?? null);
          setDelivering(false);
          setPhase({ kind: 'ready', context, checked, hint });
        }
      },
    );
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (viaExtension) {
      // No passphrase on this page: the extension asks for it in its own window, after showing what is approved.
      if (extensionReady && phase.kind === 'ready') {
        setLocalError(null);
        confirm(() => null);
      }
      return;
    }
    const field = passphrase.current;
    if (phase.kind !== 'ready' || field === null) {
      return;
    }
    if (field.read() === '') {
      setLocalError('Enter the admin passphrase to sign. Nothing was signed.');
      return;
    }
    setLocalError(null);
    confirm(() => {
      const value = field.read();
      field.clear();
      return value;
    });
  };

  const title = `Approve ${row.name}?`;

  if (phase.kind === 'loading') {
    return (
      <Frame ref={frame} row={row} title={title} footer={<ButtonAction label="Cancel" variant="secondary" onClick={onClose} />}>
        <Spinner size="sm" label="Checking the candidacy and the machines to inform..." />
      </Frame>
    );
  }
  if (phase.kind === 'refused') {
    return (
      <Frame ref={frame} row={row} title={title} footer={<ButtonAction label="Close" variant="secondary" onClick={onClose} />}>
        <VerticalStack gap="gap-2">
          <Notice variant="danger" label={phase.message} />
          <AuditNoteLine note={phase.auditNote ?? null} />
        </VerticalStack>
      </Frame>
    );
  }

  if (phase.kind === 'done') {
    const { distribution } = phase.result;
    // Some machine did not get its documents: comparing the codes now would be premature (the timeline keeps that step to do).
    const documentsMissing = distribution.status === 'partial' || distribution.status === 'failed';
    // Sends the documents again (no passphrase, nothing signed): the panel shows the new report and the timeline follows it.
    const retryDelivery = phase.result.retryDelivery;
    const onRetry = retryDelivery === undefined || !canRetryFromPage(distribution)
      ? undefined
      : async () => {
          onRunning(true);
          try {
            const next = await retryDelivery();
            if (progress.current !== undefined) {
              report({ ...progress.current, delivery: next.status, waiting: next.waiting });
            }
            if (mounted.current) {
              setPhase({ ...phase, result: { ...phase.result, distribution: next } });
            }
          } finally {
            onRunning(false);
          }
        };
    return (
      <OutcomeView
        outcome={outcomeOf(distribution, onRetry !== undefined)}
        text={distribution.text}
        retryCommand={distribution.retryCommand}
        {...(onRetry === undefined ? {} : { onRetry })}
        onClose={onClose}
        frame={(content, actions) => (
          <Frame ref={frame} row={row} title={`${row.name} approved`} footer={<HorizontalStack gap="gap-2" justify="justify-end">{actions}</HorizontalStack>}>
            {content}
          </Frame>
        )}
      >
        {phase.noCode ? (
          // Enrolled before: its admin key is already pinned, it prints no code and asks for no comparison.
          <Text text="No code to compare: this machine already trusts your admin key." />
        ) : (
          <VerticalStack gap="gap-2">
            <SecurityCodeCompare code={phase.result.finalCode} name={row.name} {...(documentsMissing ? { heldBack: HELD_BACK } : {})} />
            {!documentsMissing && (
              <LabelledStack as="p" direction="block" breakWords="words" textSm>
                <Text inlineCode text={`Compare it with the code shown on ${row.name} and answer there: N if they differ, then run \`machine admin revoke ${row.name}\` on this machine.`} />
              </LabelledStack>
            )}
          </VerticalStack>
        )}
        {keepProblem !== null && <Notice variant="warning" label={keepProblem} />}
      </OutcomeView>
    );
  }

  const busy = phase.kind === 'signing';
  const { checked, hint } = phase;
  return (
    <Frame
      row={row}
      title={title}
      footer={
        <HorizontalStack gap="gap-2" justify="justify-end">
          <ButtonAction label="Cancel" variant="secondary" onClick={onClose} disabled={busy} />
          <ButtonAction type="submit" form={FORM_ID} label={viaExtension ? 'Approve with extension' : 'Sign and approve'} variant="primary" disabled={busy || (viaExtension && !extensionReady)} />
        </HorizontalStack>
      }
    >
      <VerticalStack gap="gap-3">
        {/* While busy the form is replaced by ONE status line. The field stays MOUNTED (plain `hidden`): the passphrase was taken already, and the focus returns to it after an error. */}
        {busy && (
          <LabelledStack direction="block" testId="busy-line">
            <Spinner size="sm" label={delivering ? 'Sending the documents...' : 'Signing...'} />
          </LabelledStack>
        )}
        <LabelledStack direction="block" hidden={busy}>
          <VerticalStack gap="gap-3">
            {/* Plain text, not a Notice: it is a help line, and a Notice of this length offers a "Show more" that hides nothing. */}
            <Text size="sm" text={validitySentence(row.name, checked.peersToInform.map((p) => p.name))} />
            {checked.warnings.map((w) => (
              <Notice key={w} variant="warning" label={w} />
            ))}
            <LabelledStack as="form" direction="block" id={FORM_ID} onSubmit={submit}>
              <VerticalStack gap="gap-3">
                {viaExtension ? (
                  <ExtensionSignRow supported identity={{ adminKeyId: phase.context.adminKeyId, adminPublicKey: phase.context.adminPublicKey }} />
                ) : (
                  <>
                    {/* Same fixed username as the unlock form: the browser offers ONE saved login for the admin passphrase, never the app-core PIN. */}
                    <HiddenUsername username="machine-admin" name="machine-admin-username" />
                    {/* FieldSecret is uncontrolled: the passphrase lives in its input only, read by take() and cleared at once. */}
                    <FieldSecret ref={passphrase} id="machine-admin-passphrase" label="Admin passphrase" {...hintHelpText(hint)} name="machine-admin-passphrase" autoComplete="current-password" disabled={busy} />
                  </>
                )}
                {shown !== null && <Notice variant="danger" label={shownMessage(shown)} />}
                {shown !== null && localError === null && <AuditNoteLine note={auditNote} />}
              </VerticalStack>
            </LabelledStack>
          </VerticalStack>
        </LabelledStack>
      </VerticalStack>
    </Frame>
  );
}
