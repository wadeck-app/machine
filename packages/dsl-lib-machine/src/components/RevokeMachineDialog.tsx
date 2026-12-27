import React, { useEffect, useRef, useState } from 'react';
import { Text } from '@wadeck-app/dsl-ui';
import { readAdminKeyHint, type AllowApi } from '../lib/allowFlow.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { loadRevokeContext, signAndRevoke, type RevokeContext, type RevokeResult, type RevokeRow } from '../lib/revokeFlow.js';
import { canRetryFromPage, outcomeOf } from '../lib/deliveryOutcome.js';
import { auditNoteOf, reportAdminFailure, type AuditNote } from '../lib/adminFailure.js';
import { ConfirmSignModal } from './ConfirmSignModal.js';
import { OutcomeDialog } from './OutcomeDialog.js';

// The confirmation of ONE revocation (admin-ui.md, "Revoke from the page"): what `machine admin revoke <machine>` does, with the admin passphrase and the unlocked key
// living ONLY in this page. The passphrase is asked at EVERY revocation (ConfirmSignModal `askEveryTime`: no unlock window), taken once, and used for one unlock that
// signs the revocation list and the documents for the other peers. It is never kept and never sent: only signed and sealed documents are posted.

type Phase =
  | { kind: 'loading' }
  | { kind: 'refused'; message: string; auditNote?: AuditNote }
  | { kind: 'ready'; context: RevokeContext; hint: string | undefined }
  | { kind: 'signing'; context: RevokeContext; hint: string | undefined }
  | { kind: 'done'; result: RevokeResult };

export interface RevokeMachineDialogProps {
  row: RevokeRow;
  api: AllowApi;
  onClose: () => void;
  /** The daemon installed the revocation (whatever the delivery to the peers): the page list must catch up. */
  onRevoked: () => void;
}

export function RevokeMachineDialog({ row, api, onClose, onRevoked }: RevokeMachineDialogProps) {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [error, setError] = useState<string | null>(null);
  // Whether the failure shown in `error` was recorded in the audit log (decision 125).
  const [auditNote, setAuditNote] = useState<AuditNote | null>(null);
  // The signature is made and the key is locked: what follows is the daemon and the relay ("Sending the documents...").
  const [sending, setSending] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    (async () => {
      try {
        const context = await loadRevokeContext(api, row);
        // The hint of the key is stored in clear: read it now, so it is on screen before the passphrase is typed (a damaged key file stops here, with its fix).
        const hint = await readAdminKeyHint(api);
        if (mounted.current) {
          setPhase({ kind: 'ready', context, hint });
        }
      } catch (e) {
        // Refused before any signature (the machine, the context, the key file): ONE audit line (decision 125), and the dialog says so.
        const note = await reportAdminFailure(api, { action: 'revoke', target: { uuid: row.uuid, name: row.name } }, e, 'derive');
        if (mounted.current) {
          setPhase({ kind: 'refused', message: (e as Error).message, ...(note !== undefined ? { auditNote: note } : {}) });
        }
      }
    })();
    return () => {
      mounted.current = false;
    };
  }, [api, row]);

  const title = `Revoke ${row.name}?`;

  const confirm = (take: () => string | null) => {
    if (phase.kind !== 'ready') {
      return;
    }
    const { context, hint } = phase;
    // The passphrase is a local variable of this call: read and cleared from the field at once, never stored, never passed anywhere but the signature.
    let passphrase = take();
    // Null is the extension route (setting ON): the passphrase is typed in the extension window and never here.
    if (passphrase === null && !signerRoute.enabled()) {
      setError('The admin passphrase is asked at every revocation: type it. Nothing was signed.');
      return;
    }
    setError(null);
    setSending(false);
    setPhase({ kind: 'signing', context, hint });
    signAndRevoke(api, context, passphrase, Math.floor(Date.now() / 1000), {
      onSigned: () => {
        if (mounted.current) {
          setSending(true);
        }
      },
    }).then(
      (result) => {
        passphrase = '';
        // The daemon installed the list: the page list catches up now, behind the dialog.
        onRevoked();
        if (mounted.current) {
          setPhase({ kind: 'done', result });
        }
      },
      (e: unknown) => {
        passphrase = '';
        if (mounted.current) {
          setError((e as Error).message);
          setAuditNote(auditNoteOf(e) ?? null);
          setPhase({ kind: 'ready', context, hint });
        }
      },
    );
  };

  if (phase.kind === 'loading') {
    return <ConfirmSignModal title={title} details={[]} warning="" needsPassphrase={false} confirmLabel="" onConfirm={() => undefined} onCancel={onClose} notes={['Checking the machine and the machines to tell...']} />;
  }
  if (phase.kind === 'refused') {
    return <ConfirmSignModal title={title} details={[]} warning="" needsPassphrase={false} confirmLabel="" error={phase.message} errorNote={phase.auditNote ?? null} onConfirm={() => undefined} onCancel={onClose} />;
  }

  if (phase.kind === 'done') {
    const { distribution } = phase.result;
    const retryDelivery = phase.result.retryDelivery;
    const onRetry = retryDelivery === undefined || !canRetryFromPage(distribution)
      ? undefined
      : async () => {
          const next = await retryDelivery();
          if (mounted.current) {
            setPhase({ kind: 'done', result: { ...phase.result, distribution: next } });
          }
        };
    return (
      <OutcomeDialog
        title={`${row.name} revoked`}
        outcome={outcomeOf(distribution, onRetry !== undefined)}
        text={distribution.text}
        retryCommand={distribution.retryCommand}
        {...(onRetry === undefined ? {} : { onRetry })}
        onClose={onClose}
      />
    );
  }

  const { context, hint } = phase;
  const inform = context.recipients.map((r) => r.body.name);
  return (
    <ConfirmSignModal
      title={title}
      details={[]}
      warning=""
      confirmLabel="Sign and revoke"
      confirmVariant="danger"
      busy={phase.kind === 'signing'}
      busyLabel={sending ? 'Sending the documents...' : 'Signing...'}
      error={error}
      errorNote={error === null ? null : auditNote}
      hint={hint ?? null}
      askEveryTime
      extensionSigning
      // Nothing to choose or type: the extension window opens by itself, it is the one place of decision.
      autoStartExtension
      extensionIdentity={{ adminKeyId: context.adminKeyId, adminPublicKey: context.adminPublicKey }}
      onConfirm={confirm}
      onCancel={onClose}
    >
      {/* Plain text, not a Notice: it is a help line, and a Notice of this length offers a "Show more" that hides nothing. */}
      <Text size="sm" text={`Revokes ${row.name}: this machine stops trusting it now, and ${inform.length === 0 ? 'there is no other machine to tell' : `${inform.join(', ')} will be told to stop too`}. It can come back only through a new approval.`} />
    </ConfirmSignModal>
  );
}
