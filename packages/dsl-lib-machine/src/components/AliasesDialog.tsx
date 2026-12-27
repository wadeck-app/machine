import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Text } from '@wadeck-app/dsl-ui';
import { previewAliasChange, signAndChangeAlias, type AliasChange, type AliasesContext } from '../lib/aliasesFlow.js';
import { type AllowApi } from '../lib/allowFlow.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { auditNoteOf, reportAdminFailure, type AuditNote } from '../lib/adminFailure.js';
import type { AliasesPhase } from '../lib/aliasesPhase.js';
import { AliasesDoneDialog } from './AliasesDoneDialog.js';
import { AliasesFormBody } from './AliasesFormBody.js';
import { ConfirmSignModal } from './ConfirmSignModal.js';
import { useAliasesPhase } from './useAliasesPhase.js';

// The network aliases of ONE machine (decision 116; admin-ui.md, "Rename and aliases from the page"): the admin-signed labels that mean the same machine on every machine of
// the network. One form: the aliases the machine has, one alias field, the passphrase, [Close] [Save alias]. EACH change is its own signature, in the same dialog: the admin
// passphrase is asked now (`askEveryTime`), taken once, and used for one unlock that signs the whole new list and the documents; it is never kept or sent. Removing one opens
// a small dialog that holds its own passphrase field. The plan the CLI makes is run on the context first, so a refused alias is said under the field and Save is off. An alias
// is a label for a human, never a right.

export interface AliasesDialogProps {
  /** The machine of the row that opened the dialog: the aliases listed and added are its own. */
  row: { uuid: string; name: string };
  api: AllowApi;
  onClose: () => void;
  /** The daemon kept a new list (whatever the delivery): the page list (the Aliases column) must catch up. */
  onChanged: () => void;
}

export function AliasesDialog({ row, api, onClose, onChanged }: AliasesDialogProps) {
  const { phase, setPhase, mounted } = useAliasesPhase(api, row);
  const [alias, setAlias] = useState('');
  const [error, setError] = useState<string | null>(null);
  // Whether the failure shown in `error` was recorded in the audit log (decision 125).
  const [auditNote, setAuditNote] = useState<AuditNote | null>(null);
  // The signature is made: the form is replaced by one status line ("Signing...", then "Sending the documents...").
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const focused = useRef(false);

  useEffect(() => {
    if (phase.kind === 'form' && !focused.current) {
      focused.current = true;
      field.current?.focus();
    }
  }, [phase.kind]);

  const context = phase.kind === 'form' ? phase.context : undefined;
  const typed = alias.trim();
  const preview = useMemo(() => (context === undefined || typed === '' ? undefined : previewAliasChange(context, { action: 'set', alias: typed, uuid: row.uuid })), [context, typed, row.uuid]);

  const title = `Aliases of ${row.name}`;
  const nameOf = (ctx: AliasesContext, uuid: string): string => ctx.machines.find((m) => m.uuid === uuid)?.name ?? uuid.slice(0, 8);

  const sign = (ctx: AliasesContext, change: AliasChange, back: AliasesPhase, take: () => string | null) => {
    // The passphrase is a local variable of this call: read and cleared from the field at once, never stored, never passed anywhere but the signature.
    let passphrase = take();
    // Null is the extension route (setting ON): the passphrase is typed in the extension window and never here.
    if (passphrase === null && !signerRoute.enabled()) {
      setError('The admin passphrase is asked at every change: type it. Nothing was signed.');
      return;
    }
    setError(null);
    setSending(false);
    setBusy(true);
    signAndChangeAlias(api, ctx, change, passphrase, Math.floor(Date.now() / 1000), {
      onSigned: () => {
        if (mounted.current) {
          setSending(true);
        }
      },
    }).then(
      (result) => {
        passphrase = '';
        // The daemon kept the list: the page list catches up now, behind the dialog.
        onChanged();
        if (mounted.current) {
          // The alias that was just saved must not stay typed.
          setAlias('');
          setBusy(false);
          setPhase({ kind: 'done', result });
        }
      },
      (e: unknown) => {
        passphrase = '';
        if (mounted.current) {
          setError((e as Error).message);
          setAuditNote(auditNoteOf(e) ?? null);
          setBusy(false);
          setPhase(back);
        }
      },
    );
  };

  if (phase.kind === 'loading') {
    return <ConfirmSignModal title={title} details={[]} warning="" needsPassphrase={false} confirmLabel="" onConfirm={() => undefined} onCancel={onClose} notes={['Reading the network aliases...']} />;
  }
  if (phase.kind === 'refused') {
    return <ConfirmSignModal title={title} details={[]} warning="" needsPassphrase={false} confirmLabel="" error={phase.message} errorNote={phase.auditNote ?? null} onConfirm={() => undefined} onCancel={onClose} />;
  }
  if (phase.kind === 'done') {
    const { result } = phase;
    return <AliasesDoneDialog result={result} onClose={onClose} onRetried={(next) => mounted.current && setPhase({ kind: 'done', result: { ...result, distribution: next } })} />;
  }

  if (phase.kind === 'remove') {
    const { context: ctx, hint, change, preview: removal } = phase;
    const told = ctx.recipients.map((r) => r.body.name);
    const pointsTo = nameOf(ctx, ctx.current?.body.entries.find((e) => e.alias === removal.alias)?.uuid ?? '');
    return (
      <ConfirmSignModal
        // Its own instance per opening: the automatic start of the extension window is once per instance (Cancel back to the form, then Remove again, starts it again).
        key="remove-confirm"
        title={`Remove alias ${removal.alias}?`}
        details={[]}
        warning=""
        confirmLabel="Sign and remove"
        busy={busy}
        busyLabel={sending ? 'Sending the documents...' : 'Signing...'}
        error={error}
        errorNote={error === null ? null : auditNote}
        hint={hint ?? null}
        askEveryTime
        extensionSigning
        // Remove was the decision, nothing to choose here: the extension window opens by itself.
        autoStartExtension
        extensionIdentity={{ adminKeyId: ctx.adminKeyId, adminPublicKey: ctx.adminPublicKey }}
        onConfirm={(take) => sign(ctx, change, phase, take)}
        onCancel={() => {
          setError(null);
          setPhase({ kind: 'form', context: ctx, hint });
        }}
      >
        <Text size="sm" text={`"${removal.alias}" will no longer mean ${pointsTo} on any machine${told.length === 0 ? '.' : `: ${told.join(', ')} will be told.`}`} />
      </ConfirmSignModal>
    );
  }

  const { context: ctx, hint } = phase;
  const entries = (ctx.current?.body.entries ?? []).filter((e) => e.uuid === row.uuid);
  // Something typed that cannot be saved: the reason is under the field and Save is off.
  const problem = preview === undefined ? undefined : !preview.ok ? `${preview.message}.` : !preview.changed ? `"${preview.alias}" already points to ${row.name}: nothing to change.` : undefined;
  const savable = preview?.ok === true && preview.changed;

  const save = (take: () => string | null): void => {
    if (preview?.ok !== true || !preview.changed) {
      return;
    }
    sign(ctx, { action: 'set', alias: typed, uuid: row.uuid }, phase, take);
  };

  const remove = (aliasName: string): void => {
    const change: AliasChange = { action: 'rm', alias: aliasName };
    const planned = previewAliasChange(ctx, change);
    if (!planned.ok) {
      const refused = `${planned.message}. Nothing was signed.`;
      setError(refused);
      setAuditNote(null);
      // The person pressed Remove on an alias the plan refuses: a failed attempt, ONE audit line (decision 125); the note follows when it is written.
      void reportAdminFailure(api, { action: 'alias-remove' }, new Error(refused), 'derive').then((note) => {
        if (mounted.current) {
          setAuditNote(note ?? null);
        }
      });
      return;
    }
    setError(null);
    setPhase({ kind: 'remove', context: ctx, hint, change, preview: planned });
  };

  return (
    <ConfirmSignModal
      title={title}
      details={[]}
      warning=""
      confirmLabel="Save alias"
      cancelLabel="Close"
      confirmDisabled={!savable}
      busy={busy}
      busyLabel={sending ? 'Sending the documents...' : 'Signing...'}
      error={error}
      errorNote={error === null ? null : auditNote}
      hint={hint ?? null}
      askEveryTime
      extensionSigning
      extensionIdentity={{ adminKeyId: ctx.adminKeyId, adminPublicKey: ctx.adminPublicKey }}
      autoFocusCancel={false}
      onConfirm={save}
      onCancel={onClose}
    >
      <AliasesFormBody
        machineName={row.name}
        entries={entries}
        field={field}
        alias={alias}
        typed={typed}
        preview={preview}
        problem={problem}
        onAlias={(v) => {
          setAlias(v);
          setError(null);
        }}
        onRemove={remove}
      />
    </ConfirmSignModal>
  );
}
