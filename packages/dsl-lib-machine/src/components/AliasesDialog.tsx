import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ButtonAction, FieldText, HorizontalStack, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { loadAliasesContext, previewAliasChange, signAndChangeAlias, type AliasChange, type AliasesContext, type AliasesResult, type AliasPreview } from '../lib/aliasesFlow.js';
import { readAdminKeyHint, type AllowApi } from '../lib/allowFlow.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { canRetryFromPage, outcomeOf } from '../lib/deliveryOutcome.js';
import { NAME_RULE } from '../lib/renameFlow.js';
import { auditNoteOf, reportAdminFailure, type AuditNote } from '../lib/adminFailure.js';
import { ConfirmSignModal } from './ConfirmSignModal.js';
import { OutcomeDialog } from './OutcomeDialog.js';
import { LabelledStack } from './forks/LabelledStack.js';

// The network aliases of ONE machine (decision 116; admin-ui.md, "Rename and aliases from the page"): the admin-signed labels that mean the same machine on every machine of
// the network. One form: the aliases the machine has, one alias field, the passphrase, [Close] [Save alias]. EACH change is its own signature, in the same dialog: the admin
// passphrase is asked now (`askEveryTime`), taken once, and used for one unlock that signs the whole new list and the documents; it is never kept or sent. Removing one opens
// a small dialog that holds its own passphrase field. The plan the CLI makes is run on the context first, so a refused alias is said under the field and Save is off. An alias
// is a label for a human, never a right.

type Phase =
  | { kind: 'loading' }
  | { kind: 'refused'; message: string; auditNote?: AuditNote }
  | { kind: 'form'; context: AliasesContext; hint: string | undefined }
  | { kind: 'remove'; context: AliasesContext; hint: string | undefined; change: AliasChange; preview: Extract<AliasPreview, { ok: true }> }
  | { kind: 'done'; result: AliasesResult };

export interface AliasesDialogProps {
  /** The machine of the row that opened the dialog: the aliases listed and added are its own. */
  row: { uuid: string; name: string };
  api: AllowApi;
  onClose: () => void;
  /** The daemon kept a new list (whatever the delivery): the page list (the Aliases column) must catch up. */
  onChanged: () => void;
}

export function AliasesDialog({ row, api, onClose, onChanged }: AliasesDialogProps) {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [alias, setAlias] = useState('');
  const [error, setError] = useState<string | null>(null);
  // Whether the failure shown in `error` was recorded in the audit log (decision 125).
  const [auditNote, setAuditNote] = useState<AuditNote | null>(null);
  // The signature is made: the form is replaced by one status line ("Signing...", then "Sending the documents...").
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const mounted = useRef(true);
  const field = useRef<HTMLInputElement>(null);
  const focused = useRef(false);

  useEffect(() => {
    mounted.current = true;
    (async () => {
      try {
        const context = await loadAliasesContext(api);
        // The hint of the key is stored in clear: read it now, so it is on screen before the passphrase is typed (a damaged key file stops here, with its fix).
        const hint = await readAdminKeyHint(api);
        if (mounted.current) {
          setPhase({ kind: 'form', context, hint });
        }
      } catch (e) {
        // Refused before any signature (the machine, the context, the key file): ONE audit line (decision 125), and the dialog says so.
        const note = await reportAdminFailure(api, { action: 'alias', target: { uuid: row.uuid, name: row.name } }, e, 'derive');
        if (mounted.current) {
          setPhase({ kind: 'refused', message: (e as Error).message, ...(note !== undefined ? { auditNote: note } : {}) });
        }
      }
    })();
    return () => {
      mounted.current = false;
    };
  }, [api]);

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

  const sign = (ctx: AliasesContext, change: AliasChange, back: Phase, take: () => string | null) => {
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
    const { distribution } = result;
    const retryDelivery = result.retryDelivery;
    const onRetry =
      retryDelivery === undefined || !canRetryFromPage(distribution)
        ? undefined
        : async () => {
            const next = await retryDelivery();
            if (mounted.current) {
              setPhase({ kind: 'done', result: { ...result, distribution: next } });
            }
          };
    return (
      <OutcomeDialog
        title={`Network alias ${result.alias} ${result.action === 'set' ? 'set' : 'removed'}`}
        outcome={outcomeOf(distribution, onRetry !== undefined)}
        text={distribution.text}
        retryCommand={distribution.retryCommand}
        {...(onRetry === undefined ? {} : { onRetry })}
        onClose={onClose}
      />
    );
  }

  if (phase.kind === 'remove') {
    const { context: ctx, hint, change, preview: removal } = phase;
    const told = ctx.recipients.map((r) => r.body.name);
    const pointsTo = nameOf(ctx, ctx.current?.body.entries.find((e) => e.alias === removal.alias)?.uuid ?? '');
    return (
      <ConfirmSignModal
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
      {/* Plain text, not a Notice: it is a help line, and a Notice of this length offers a "Show more" that hides nothing. */}
      <Text size="sm" text={`A network alias means ${row.name} on every machine of the network. It is never a right: it only decides which machine a name means.`} />
      {entries.length === 0 ? (
        <Text size="sm" tone="muted" text="No network alias yet: add one below." />
      ) : (
        <LabelledStack as="ul" label={`Aliases of ${row.name}`} gap="2" textSm>
          {entries.map((e) => (
            <HorizontalStack as="li" key={e.alias} align="items-center" justify="justify-between" gap="gap-3">
              <LabelledStack as="span" direction="block" grow>
                <Text mono text={e.alias} />
              </LabelledStack>
              <LabelledStack as="span" direction="block" noShrink>
                <ButtonAction label="Remove" ariaLabel={`Remove alias ${e.alias}`} variant="danger-outline" size="xs" onClick={() => remove(e.alias)} />
              </LabelledStack>
            </HorizontalStack>
          ))}
        </LabelledStack>
      )}
      <VerticalStack gap="gap-2">
        <FieldText
          ref={field}
          label="Alias"
          description={NAME_RULE}
          name="machine-network-alias"
          autoComplete="off"
          maxLength={64}
          value={alias}
          onChange={(v) => {
            setAlias(v);
            setError(null);
          }}
          {...(problem === undefined ? {} : { error: problem })}
        />
        {preview?.ok === true && preview.changed && <Text size="sm" text={`Will be saved as: ${preview.alias}${typed === preview.alias ? '' : ` (you typed "${typed}")`}`} />}
      </VerticalStack>
    </ConfirmSignModal>
  );
}
