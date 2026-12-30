import React from 'react';
import { ButtonAction, FieldSecret, FormScope, HorizontalStack, Notice, Spinner, Text, VerticalStack, type FieldSecretHandle } from '@wadeck-app/dsl-ui';
import type { AuditNote } from '../lib/adminFailure.js';
import { validitySentence, type Approvable, type ApproveContext, type ApproveRow } from '../lib/approveFlow.js';
import { hintHelpText } from '../lib/passphraseHint.js';
import { cancelPendingExtensionAsks } from '../lib/signer/bodySigner.js';
import { usePendingExtensionAsk } from './usePendingExtensionAsk.js';
import { ApproveFrame } from './ApproveFrame.js';
import { AuditNoteLine } from './AuditNoteLine.js';
import { ExtensionSignRow } from './ExtensionSignRow.js';
import { RefusalNotice } from './RefusalNotice.js';
import { ErrorNotice } from './ErrorNotice.js';
import { LabelledStack } from './forks/LabelledStack.js';

/** The form the footer button belongs to (HTML `form` attribute). */
const FORM_ID = 'approve-candidacy-form';

/** What the core says when the key cannot be unlocked (machine-webcrypto adminKey.ts): the same message for a wrong passphrase and a damaged file. */
const WRONG_PASSPHRASE = /wrong passphrase or damaged key file/;

/** A wrong passphrase says what to do first (nothing was signed, retype), the message of the core follows as the detail. */
const shownMessage = (message: string): string => (WRONG_PASSPHRASE.test(message) ? `Nothing was signed. Retype the passphrase. Detail: ${message}` : message);

export interface ApproveCandidacyFormProps {
  row: ApproveRow;
  title: string;
  context: ApproveContext;
  checked: Approvable;
  hint: string | undefined;
  /** The signature or the sending of the documents runs: the form is replaced by one status line (the field stays mounted, hidden). */
  busy: boolean;
  /** The signature is made: the documents are being sent. */
  delivering: boolean;
  viaExtension: boolean;
  extensionReady: boolean;
  /** The message to show (the empty field, or the failure of the last attempt). */
  shown: string | null;
  /** `shown` is the failure of a signature attempt, so its audit note applies. */
  localError: string | null;
  auditNote: AuditNote | null;
  passphraseRef: React.Ref<FieldSecretHandle>;
  frameRef: React.Ref<HTMLElement>;
  onSubmit: () => void;
  onClose: () => void;
}

/** The form of the approval: the validity sentence, the warnings, and the passphrase field (or the state of the extension), with Cancel and Sign in the footer. */
export function ApproveCandidacyForm({ row, title, context, checked, hint, busy, delivering, viaExtension, extensionReady, shown, localError, auditNote, passphraseRef, frameRef, onSubmit, onClose }: ApproveCandidacyFormProps) {
  // Waiting for the extension window: Cancel gives the signature up (nothing is signed or sent). While the documents are sent there is nothing to stop.
  const waitingForExtension = usePendingExtensionAsk() && viaExtension && busy;
  return (
    <ApproveFrame
      ref={frameRef}
      row={row}
      title={title}
      footer={
        <HorizontalStack gap="gap-2" justify="justify-end">
          <ButtonAction label="Cancel" variant="secondary" onClick={waitingForExtension ? cancelPendingExtensionAsks : onClose} disabled={busy && !waitingForExtension} />
          <ButtonAction type="submit" form={FORM_ID} label={viaExtension ? 'Approve with extension' : 'Sign and approve'} variant="primary" disabled={busy || (viaExtension && !extensionReady)} />
        </HorizontalStack>
      }
    >
      <VerticalStack gap="gap-3">
        {/* While busy the form is replaced by ONE status line. The field stays MOUNTED (plain `hidden`): the passphrase was taken already, and the focus returns to it after an error. */}
        {busy && (
          <LabelledStack direction="block" testId="busy-line">
            <Spinner size="sm" label={delivering ? 'Sending the documents...' : waitingForExtension ? 'Waiting for your signature in the extension window...' : 'Signing...'} />
          </LabelledStack>
        )}
        <LabelledStack direction="block" hidden={busy}>
          <VerticalStack gap="gap-3">
            {/* Plain text, not a Notice: it is a help line, and a Notice of this length offers a "Show more" that hides nothing. */}
            <Text size="sm" text={validitySentence(row.name, checked.peersToInform.map((p) => p.name))} />
            {checked.warnings.map((w) => (
              <Notice key={w} variant="warning" label={w} />
            ))}
            <FormScope id={FORM_ID} onSubmit={onSubmit}>
              <VerticalStack gap="gap-3">
                {viaExtension ? (
                  <ExtensionSignRow supported identity={{ adminKeyId: context.adminKeyId, adminPublicKey: context.adminPublicKey }} />
                ) : (
                  // FieldSecret is uncontrolled: the passphrase lives in its input only, read by take() and cleared at once.
                  <FieldSecret ref={passphraseRef} id="machine-admin-passphrase" label="Admin passphrase" {...hintHelpText(hint)} name="machine-admin-passphrase" autoComplete="current-password" username="machine-admin" disabled={busy} />
                )}
                {shown !== null && (shown.includes('Technical: ') ? <ErrorNotice message={shownMessage(shown)} /> : <RefusalNotice message={shownMessage(shown)} />)}
                {shown !== null && localError === null && <AuditNoteLine note={auditNote} />}
              </VerticalStack>
            </FormScope>
          </VerticalStack>
        </LabelledStack>
      </VerticalStack>
    </ApproveFrame>
  );
}
