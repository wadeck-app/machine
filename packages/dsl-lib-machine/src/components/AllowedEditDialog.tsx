import React, { useMemo, useState } from 'react';
import { Checkbox, Notice, VerticalStack, Text, KeyValueList } from '@wadeck-app/dsl-ui';
import type { AllowApi } from '../lib/allowFlow.js';
import { auditNoteOf, reportAdminFailure, type AuditNote } from '../lib/adminFailure.js';
import { editNotDelivered, editOutcome, failedEdit, prepareEdit, RECORDED_BUT_NOT_DELIVERED, signAndSubmitEdit, type EditAction, type EditOutcome, type EditRef } from '../lib/allowedEdit.js';
import { commandLines, editConsequence, editDetails, emptiedWarning } from '../lib/allowedEditView.js';
import { lifetimeInput, lifetimeWords, type LifetimeChoice } from '../lib/lifetimeChoice.js';
import { cardFlags } from '../lib/quickAllow.js';
import type { AllowedEntryData, AllowedMachineData } from './AllowedList.js';
import { ReadUnavailableError } from '../lib/policyReadFlow.js';
import { ConfirmSignModal } from './ConfirmSignModal.js';
import { LifetimePicker } from './LifetimePicker.js';
import { useAdminKey } from './useAdminKey.js';
import { useAllowedEditPreview } from './useAllowedEditPreview.js';

// The confirmation of a delete or a change of lifetime on the Allowed page (decision 112): the machine, the shell(s), the EXACT command(s) and what happens,
// then the admin passphrase (or one click when the key is unlocked in this page, decision 92). The next policy is computed here from the verified base
// (allowedEdit.ts); a policy that moved since the page was read is refused BEFORE the passphrase with the fix.

export interface AllowedEditDialogProps {
  machine: AllowedMachineData;
  /** The selected rows: the exact entries that are listed, whatever the page shows now. */
  rows: AllowedEntryData[];
  action: EditAction['kind'];
  /** The lifetime a change of lifetime opens with (picked in the batch bar). Absent: once. */
  initialChoice?: LifetimeChoice;
  api: AllowApi;
  /** Safer mode of the Requests page (decision 98), read from the same browser storage. */
  saferMode: boolean;
  onClose: () => void;
  /** The change is signed and recorded: the page reads the list again and shows the line. */
  onDone: (outcome: EditOutcome) => void;
}


const START_CHOICE: LifetimeChoice = { kind: 'once', customKind: 'duration', customText: '' };

const refOf = (r: AllowedEntryData): EditRef => ({ shell: r.shell, text: r.text, index: r.index, peerUuid: r.peerUuid });
const plural = (n: number): string => `${n} allowed command${n === 1 ? '' : 's'}`;

export function AllowedEditDialog({ machine, rows, action, initialChoice, api, saferMode, onClose, onDone }: AllowedEditDialogProps) {
  const [choice, setChoice] = useState<LifetimeChoice>(initialChoice ?? START_CHOICE);
  const [error, setError] = useState<string | null>(null);
  // Whether the failure shown in `error` was recorded in the audit log (decision 125).
  const [auditNote, setAuditNote] = useState<AuditNote | null>(null);
  const [busy, setBusy] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  // The machine could not be read (MACH-174): the dialog says why and, when a copy is held here, offers the explicit choice to sign on it.
  const [unavailable, setUnavailable] = useState<ReadUnavailableError | null>(null);
  const { unlocked } = useAdminKey();
  const refs = useMemo(() => rows.map(refOf), [rows]);
  const resolution = useMemo(() => lifetimeInput(choice), [choice]);
  const { phase, preview, mounted } = useAllowedEditPreview({ api, machine, action, refs, resolution });

  const name = machine.name;
  const title = action === 'delete' ? `Delete ${plural(rows.length)} on ${name}?` : `Change the lifetime of ${plural(rows.length)} on ${name}?`;

  if (phase.kind === 'loading') {
    return <ConfirmSignModal title={title} details={[]} warning="" needsPassphrase={false} confirmLabel="" onConfirm={() => undefined} onCancel={onClose} notes={['Checking the current policy...']} />;
  }
  if (phase.kind === 'failed' || (action === 'delete' && (preview === null || 'problem' in preview))) {
    const message = phase.kind === 'failed' ? phase.message : preview !== null && 'problem' in preview ? preview.problem : '';
    return <ConfirmSignModal title={title} details={[]} warning="" needsPassphrase={false} confirmLabel="" error={message} errorNote={phase.kind === 'failed' ? (phase.auditNote ?? null) : null} onConfirm={() => undefined} onCancel={onClose} />;
  }

  const prepared = preview !== null && 'prepared' in preview ? preview.prepared : undefined;
  const nowSeconds = Math.floor(Date.now() / 1000);
  const words = resolution.ok ? lifetimeWords(resolution.limits(nowSeconds), nowSeconds) : null;
  const flags = action === 'lifetime' ? cardFlags(choice, undefined) : [];
  // Safer mode (decision 98): a flagged lifetime is not signed by one click of an unlocked key. A locked key asks the passphrase, which is the explicit step.
  const needsAck = saferMode && unlocked && flags.length > 0;
  const lines = commandLines(rows, action, prepared);
  const emptied = action === 'delete' ? emptiedWarning(prepared, rows, name) : undefined;
  const details = editDetails(prepared, machine);

  const confirm = (take: () => string | null, onCopy = false) => {
    if (action === 'lifetime' && !resolution.ok) {
      setError(resolution.message);
      return;
    }
    if (prepared === undefined) {
      if (preview !== null && 'problem' in preview) {
        // The person pressed sign on a change the policy refuses: that is a failed attempt, ONE audit line (decision 125); the note follows when it is written.
        setError(preview.problem);
        setAuditNote(null);
        void reportAdminFailure(api, failedEdit({ target: machine }, action, refs), new Error(preview.problem), 'derive').then((note) => {
          if (mounted.current) {
            setAuditNote(note ?? null);
          }
        });
        return;
      }
      setError('The next policy is not ready yet (the current policy is still being checked): try again in a moment. Nothing was signed.');
      return;
    }
    if (needsAck && !acknowledged) {
      setError(`Safer mode is on and this lifetime is flagged (${flags.join('; ')}): tick "I understand" to sign it, or choose another lifetime. Nothing was signed.`);
      return;
    }
    // The passphrase is a local variable of this call: read and cleared from the field at once, never stored, never passed anywhere but the signature.
    let passphrase = take();
    setError(null);
    setUnavailable(null);
    setBusy(true);
    const now = Math.floor(Date.now() / 1000);
    const { context: ctx } = phase;
    // A lifetime change signs what the person sees NOW: the policy is prepared again from the choice at the time of the signature.
    const run = async () => {
      const toSign = action === 'lifetime' && resolution.ok ? await prepareEdit(ctx, machine.version ?? 0, refs, { kind: 'lifetime', lifetime: resolution.flags }, now) : prepared;
      // Another machine: the edit is rebuilt on the policy READ from it (same entries, same action, same version as the page shows), never signed on the copy unless chosen.
      const edit: EditAction = action === 'lifetime' && resolution.ok ? { kind: 'lifetime', lifetime: resolution.flags } : { kind: 'delete' };
      return { toSign, result: await signAndSubmitEdit(api, ctx, toSign, passphrase, now, undefined, { onCopy, rebuild: (fresh) => prepareEdit(fresh, machine.version ?? 0, refs, edit, now) }) };
    };
    run().then(
      ({ toSign, result }) => {
        passphrase = '';
        onDone(editOutcome(toSign, name, result));
      },
      (e: unknown) => {
        passphrase = '';
        const message = (e as Error).message;
        if (RECORDED_BUT_NOT_DELIVERED.test(message)) {
          onDone(editNotDelivered(prepared, name, message));
          return;
        }
        if (mounted.current) {
          setError(message);
          setUnavailable(e instanceof ReadUnavailableError ? e : null);
          setAuditNote(auditNoteOf(e) ?? null);
          setBusy(false);
        }
      },
    );
  };

  return (
    <ConfirmSignModal
      title={title}
      details={[]}
      warning=""
      // Compact layout: the title names the machine, the commands are one line each, ONE consequence line; the version and the destination are in the folded Details.
      consequence={editConsequence(rows.length, action, words)}
      folded={details.length === 0 ? undefined : <KeyValueList ariaLabel="Policy details" items={details.map((d, i) => ({ label: i === 0 ? 'Policy' : 'Delivery', value: d }))} />}
      confirmLabel={action === 'delete' ? 'Sign and delete' : 'Sign and change lifetime'}
      confirmVariant={action === 'delete' ? 'danger' : 'primary'}
      busy={busy}
      error={error}
      errorNote={error === null ? null : auditNote}
      hint={phase.hint ?? null}
      extensionSigning
      // Deleting has nothing to choose or type (the lifetime change has a picker): the extension window opens by itself, unless a warning must be read first.
      autoStartExtension={action === 'delete' && emptied === undefined}
      extensionIdentity={{ adminKeyId: phase.context.adminKeyId, adminPublicKey: phase.context.adminPublicKey }}
      onConfirm={confirm}
      alternative={unavailable?.canSignOnCopy === true ? { label: `Sign on the last verified copy without reading ${name}`, retryLabel: 'Read again and sign', onConfirm: (take) => confirm(take, true) } : undefined}
      onCancel={onClose}
    >
      <VerticalStack gap="gap-0.5" role="group" ariaLabel="Commands">
        {lines.map((l, i) => (
          <Text key={i} block mono size="sm" wrap="anywhere" text={l} />
        ))}
      </VerticalStack>
      {emptied !== undefined && <Notice variant="warning" label={emptied} />}
      {action === 'lifetime' && (
        <>
          <LifetimePicker choice={choice} onChange={(c) => { setChoice(c); setAcknowledged(false); setError(null); }} busy={busy} />
          {prepared !== undefined && prepared.widening && (
            <VerticalStack gap="gap-0" role="note"><Notice variant="warning" label="Widens rights: at least one command is allowed for longer, for more calls, or for ever than before." /></VerticalStack>
          )}
          {preview !== null && 'problem' in preview && <Notice variant="danger" label={preview.problem} />}
          {needsAck && (
            <Checkbox label={`I understand: ${flags.join('; ')}.`} aria-label={`I understand this lifetime is flagged: ${flags.join('; ')}`} checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} />
          )}
        </>
      )}
    </ConfirmSignModal>
  );
}
