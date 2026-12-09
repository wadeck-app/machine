import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FieldText, Notice, Text } from '@wadeck-app/dsl-ui';
import { readAdminKeyHint, type AllowApi } from '../lib/allowFlow.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { loadRenameContext, NAME_RULE, previewRename, RETRY_SAME_NAME_NOTE, signAndRename, type RenameContext, type RenameResult, type RenameRow } from '../lib/renameFlow.js';
import { canRetryFromPage, outcomeOf } from '../lib/deliveryOutcome.js';
import { auditNoteOf, reportAdminFailure, type AuditNote } from '../lib/adminFailure.js';
import { ConfirmSignModal } from './ConfirmSignModal.js';
import { OutcomeDialog } from './OutcomeDialog.js';

/** The sentence that asks consent for the renewal a rename of this machine causes (decision 130: the new registration has no expiry). */
const renewalSentence = (): string => 'This also renews the trust of this machine on every peer, with no expiry (until you revoke it), whatever each peer held before.';

// The confirmation of ONE rename (admin-ui.md, "Rename and aliases from the page"): what `machine admin rename <machine> <new-name>` does, with the admin passphrase and the
// unlocked key living ONLY in this page. The passphrase is asked at EVERY rename (ConfirmSignModal `askEveryTime`), taken once, and used for one unlock that signs the
// re-issued registration and the documents. A name the CLI would refuse is said under the field BEFORE the passphrase is asked, and the button is off then. Nothing secret
// is kept or sent.

type Phase =
  | { kind: 'loading' }
  | { kind: 'refused'; message: string; auditNote?: AuditNote }
  | { kind: 'ready'; context: RenameContext; hint: string | undefined }
  | { kind: 'signing'; context: RenameContext; hint: string | undefined }
  | { kind: 'done'; result: RenameResult };

export interface RenameMachineDialogProps {
  row: RenameRow;
  api: AllowApi;
  onClose: () => void;
  /** The daemon trusts the new name (whatever the delivery to the others): the page list must catch up. `newName`: the name the machine has now. */
  onRenamed: (newName: string) => void;
}

export function RenameMachineDialog({ row, api, onClose, onRenamed }: RenameMachineDialogProps) {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  // Whether the failure shown in `error` was recorded in the audit log (decision 125).
  const [auditNote, setAuditNote] = useState<AuditNote | null>(null);
  // The signature is made and the key is locked: what follows is the daemon and the relay ("Sending the documents...").
  const [sending, setSending] = useState(false);
  const mounted = useRef(true);
  const nameField = useRef<HTMLInputElement>(null);
  // The name field takes the focus when the form first appears, not again after a failed signature (the passphrase takes it then).
  const focusedName = useRef(false);

  useEffect(() => {
    mounted.current = true;
    (async () => {
      try {
        const context = await loadRenameContext(api, row);
        // The hint of the key is stored in clear: read it now, so it is on screen before the passphrase is typed (a damaged key file stops here, with its fix).
        const hint = await readAdminKeyHint(api);
        if (mounted.current) {
          setPhase({ kind: 'ready', context, hint });
        }
      } catch (e) {
        // Refused before any signature (the machine, the context, the key file): ONE audit line (decision 125), and the dialog says so.
        const note = await reportAdminFailure(api, { action: 'rename', target: { uuid: row.uuid, name: row.name } }, e, 'derive');
        if (mounted.current) {
          setPhase({ kind: 'refused', message: (e as Error).message, ...(note !== undefined ? { auditNote: note } : {}) });
        }
      }
    })();
    return () => {
      mounted.current = false;
    };
  }, [api, row]);

  useEffect(() => {
    if (phase.kind === 'ready' && !focusedName.current) {
      focusedName.current = true;
      nameField.current?.focus();
    }
  }, [phase.kind]);

  const context = phase.kind === 'ready' || phase.kind === 'signing' ? phase.context : undefined;
  const preview = useMemo(() => (context === undefined ? undefined : previewRename(context, typed, Math.floor(Date.now() / 1000))), [context, typed]);

  const title = `Rename ${row.name}?`;

  // What is wrong with the name, told together with an empty passphrase when the person presses the button (and the focus goes to the name).
  // Only nothing typed reaches here: a typed name that is refused has the button off.
  const nameProblem = (): { message: string; focus: () => void } | null => {
    if (preview === undefined || preview.ok) {
      return null;
    }
    return { message: preview.message === '' ? 'Type the new name first.' : `${preview.message}.`, focus: () => nameField.current?.focus() };
  };

  const confirm = (take: () => string | null) => {
    if (phase.kind !== 'ready' || preview === undefined) {
      return;
    }
    const { context: ctx, hint } = phase;
    if (!preview.ok) {
      const refused = preview.message === '' ? 'Type the new name first. Nothing was signed.' : `${preview.message}. Nothing was signed.`;
      setError(refused);
      setAuditNote(null);
      // The person pressed sign on a name the plan refuses: a failed attempt, ONE audit line (decision 125); the note follows when it is written.
      void reportAdminFailure(api, { action: 'rename', target: { uuid: row.uuid, name: row.name } }, new Error(refused), 'derive').then((note) => {
        if (mounted.current) {
          setAuditNote(note ?? null);
        }
      });
      return;
    }
    // The passphrase is a local variable of this call: read and cleared from the field at once, never stored, never passed anywhere but the signature.
    let passphrase = take();
    // Null is the extension route (setting ON): the passphrase is typed in the extension window and never here.
    if (passphrase === null && !signerRoute.enabled()) {
      setError('The admin passphrase is asked at every rename: type it. Nothing was signed.');
      return;
    }
    setError(null);
    setSending(false);
    setPhase({ kind: 'signing', context: ctx, hint });
    signAndRename(api, ctx, typed, passphrase, Math.floor(Date.now() / 1000), {
      onSigned: () => {
        if (mounted.current) {
          setSending(true);
        }
      },
    }).then(
      (result) => {
        passphrase = '';
        // The daemon trusts the new name: the page list catches up now, behind the dialog.
        onRenamed(result.newName);
        if (mounted.current) {
          setPhase({ kind: 'done', result });
        }
      },
      (e: unknown) => {
        passphrase = '';
        if (mounted.current) {
          setError((e as Error).message);
          setAuditNote(auditNoteOf(e) ?? null);
          setPhase({ kind: 'ready', context: ctx, hint });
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
    const { distribution, oldName, newName } = phase.result;
    const retryDelivery = phase.result.retryDelivery;
    const onRetry =
      retryDelivery === undefined || !canRetryFromPage(distribution)
        ? undefined
        : async () => {
            const next = await retryDelivery();
            if (mounted.current) {
              setPhase({ kind: 'done', result: { ...phase.result, distribution: next } });
            }
          };
    return (
      <OutcomeDialog
        title={`${oldName} renamed to ${newName}`}
        outcome={outcomeOf(distribution, onRetry !== undefined, RETRY_SAME_NAME_NOTE)}
        text={distribution.text}
        retryCommand={distribution.retryCommand}
        commandNote={RETRY_SAME_NAME_NOTE}
        {...(onRetry === undefined ? {} : { onRetry })}
        onClose={onClose}
      />
    );
  }

  const { hint } = phase;
  const newName = preview?.ok === true ? preview.name : undefined;
  const fieldError = preview !== undefined && !preview.ok && preview.message !== '' ? preview.message : undefined;
  return (
    <ConfirmSignModal
      title={title}
      details={[]}
      warning=""
      confirmLabel={newName === undefined ? 'Sign and rename' : `Sign and rename to ${newName}`}
      // Something typed that cannot be signed (nothing left after the cleaning, the current name, a name the core refuses): the reason is under the field.
      confirmDisabled={fieldError !== undefined}
      busy={phase.kind === 'signing'}
      busyLabel={sending ? 'Sending the documents...' : 'Signing...'}
      error={error}
      errorNote={error === null ? null : auditNote}
      hint={hint ?? null}
      askEveryTime
      // Only the admin machine's own rename is signable by the extension; renaming another machine derives pair secrets (E4, not built): blocking notice.
      extensionSigning={context?.self !== null && context !== undefined}
      {...(context !== undefined ? { extensionIdentity: { adminKeyId: context.adminKeyId, adminPublicKey: context.adminPublicKey } } : {})}
      autoFocusCancel={false}
      checkBeforeSigning={nameProblem}
      onConfirm={confirm}
      onCancel={onClose}
    >
      {/* Plain text, not a Notice: it is a help line, and a Notice of this length offers a "Show more" that hides nothing. */}
      <Text
        size="sm"
        text={
          context?.self === null || context === undefined
            ? `Renames ${row.name}: only its name changes. References by the old name stop working: use the new name, the uuid or an alias.`
            : `Renames ${row.name}, this machine. References by the old name stop working: use the new name, the uuid or an alias.`
        }
      />
      {/* Only for this machine: its peers hold one registration of it each, the rename issues one new one for all of them (decision 120). */}
      {context?.self !== null && context !== undefined && <Text size="sm" text={renewalSentence()} />}
      <FieldText
        ref={nameField}
        label="New name"
        description={NAME_RULE}
        name="machine-new-name"
        autoComplete="off"
        maxLength={64}
        value={typed}
        disabled={phase.kind === 'signing'}
        onChange={(v) => {
          setTyped(v);
          setError(null);
        }}
        {...(fieldError === undefined ? {} : { error: fieldError })}
      />
      {newName !== undefined && <Text size="sm" text={`Will be saved as: ${newName}${typed === newName ? '' : ` (you typed "${typed}")`}`} />}
      {preview?.ok === true && preview.capped && <Notice variant="warning" label="A name has at most 32 characters: the end of what you typed was cut." />}
    </ConfirmSignModal>
  );
}
