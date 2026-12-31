import React, { useEffect, useRef, useState } from 'react';
import { ButtonAction, HorizontalStack, Notice, VerticalStack } from '@wadeck-app/dsl-ui';
import { auditNoteOf, reportAdminFailure, type AuditNote } from '../lib/adminFailure.js';
import { allowRenewalOf, failedAllow, loadContext, prepareAllow, readAdminKeyHint, signAndSubmitAllow, type AllowApi, type AllowContext, type AllowResult } from '../lib/allowFlow.js';
import type { InputDeclaration, WaitingRenewal } from '@wadeck-app/machine-core';
import type { CallerAsk } from '../lib/callerAsk.js';
import { ReadUnavailableError } from '../lib/policyReadFlow.js';
import { adminKeyHolder } from '../lib/adminKeyHolder.js';
import { extensionReadyIn } from '../lib/signer/extensionReady.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { lifetimeInput, lifetimeWords, type LifetimeChoice, type LifetimeResolution } from '../lib/lifetimeChoice.js';
import { dismissFailureMessage } from '../lib/dismissNotice.js';
import type { AllowDialogEvent } from './allowDialogEvent.js';
import { AuditNoteLine } from './AuditNoteLine.js';
import { InlineAllowForm } from './InlineAllowForm.js';
import { MachineName } from './MachineName.js';
import { ErrorNotice } from './ErrorNotice.js';
import { MachineText } from './MachineText.js';
import { useWakingText } from './useWakingText.js';
import { LabelledStack } from './forks/LabelledStack.js';

type Phase =
  | { kind: 'loading' }
  | { kind: 'ready'; context: AllowContext; hint: string | undefined }
  | { kind: 'signing' }
  | { kind: 'info'; message: string }
  | { kind: 'failed'; message: string; auditNote?: AuditNote };

export interface InlineAllowProps {
  row: { shell: string; command: string; typed?: boolean; peer?: string; renewal?: WaitingRenewal; ask?: CallerAsk; inputDecl?: InputDeclaration };
  machine: { uuid: string; name: string };
  /** The lifetime decided on the card (its select): this component never asks for one. A valid choice (the card checked it). */
  choice: LifetimeChoice;
  /** Sign as soon as the policy is checked when the admin key is unlocked in this page (one click); locked, the compact passphrase form shows. */
  autoSign?: boolean;
  api: AllowApi;
  /** The progress of the owner (decision 86): `start` and `signed` when the signature is made, then `result`, or `failed` when the post did not go through. */
  onEvent: (event: AllowDialogEvent) => void;
  /** The form is no longer needed: cancelled, or the signature is made (the progress lives on the card). */
  onClose: () => void;
  onDone: (result: AllowResult) => void;
  /** Called when the command is already allowed (nothing to sign): the owner drops what is obsolete (the request notice of the row). It rejects when it cannot; the card then says so. Absent: it says the list catches up at its next refresh. */
  onAlreadyAllowed?: () => Promise<void>;
}

/**
 * The Allow of ONE held request, in the card (no modal). Same flow as AllowDialog: the current policy, the hint of the key, the passphrase, then the signature
 * in the page; the lifetime is the select of the card (`choice`). With `autoSign` and the admin key unlocked in this page it signs at once (one click). A
 * failure BEFORE the signature (wrong passphrase, stale policy) stays here with its cause and the form keeps working; once the policy is signed the form
 * leaves and the card shows the progress (with what was signed), and a later failure is the card's.
 */
export function InlineAllow({ row, machine, choice, autoSign = false, api, onEvent, onClose, onDone, onAlreadyAllowed }: InlineAllowProps) {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const waking = useWakingText();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The target could not be read (MACH-174): the card says why and, when a copy is held here, offers the explicit choice to sign on it.
  const [unavailable, setUnavailable] = useState<ReadUnavailableError | null>(null);
  // Whether the failure shown in `error` was recorded in the audit log (decision 125).
  const [auditNote, setAuditNote] = useState<AuditNote | null>(null);
  const mounted = useRef(true);
  const renewal = allowRenewalOf(row);
  // The effect below runs once per request: the choice it signs with is the one of the click.
  const choiceRef = useRef(choice);

  // Signs `context` with the lifetime; `take` returns the passphrase once, or null when the key held in this page signs.
  const sign = (context: AllowContext, lifetime: Extract<LifetimeResolution, { ok: true }>, take: () => string | null, onCopy = false) => {
    // The passphrase is a local variable of this call: read and cleared from the field at once, never stored, never passed anywhere but the signature.
    let passphrase = take();
    setError(null);
    setUnavailable(null);
    setBusy(true);
    setPhase((p) => (p.kind === 'ready' ? p : { kind: 'signing' }));
    let signed = false;
    const now = Math.floor(Date.now() / 1000);
    signAndSubmitAllow(api, context, { shell: row.shell, command: row.command, ...(row.typed === true ? { typed: true } : {}), lifetime: lifetime.flags, ...(renewal !== undefined ? { renewal } : {}), ...(row.inputDecl !== undefined ? { input: row.inputDecl } : {}) }, passphrase, now, () => {
      signed = true;
      // The policy is signed and the key locked: the card takes over and the form goes.
      const words = lifetimeWords(lifetime.limits(now), now);
      const what = renewal === undefined ? `${row.shell} ${JSON.stringify(row.command)}` : `renews ${row.shell} ${JSON.stringify(renewal.entry)}`;
      onEvent({ type: 'start' });
      onEvent({ type: 'signed', summary: { short: words, full: `${what} on ${machine.name}, ${words}${onCopy ? ' (built on the copy held here, not read from it)' : ''}` } });
      onClose();
    }, { onCopy }).then(
      (result) => {
        passphrase = '';
        onEvent({ type: 'result', result });
        onDone(result);
      },
      (e: unknown) => {
        passphrase = '';
        const message = (e as Error).message;
        if (signed) {
          const failedNote = auditNoteOf(e);
          onEvent({ type: 'failed', message, ...(failedNote !== undefined ? { auditNote: failedNote } : {}) });
          return;
        }
        if (mounted.current) {
          setError(message);
          setUnavailable(e instanceof ReadUnavailableError ? e : null);
          setAuditNote(auditNoteOf(e) ?? null);
          setBusy(false);
          // Back to the form (with the passphrase field when the key is locked now) to try again.
          setPhase((p) => (p.kind === 'ready' ? p : { kind: 'ready', context, hint: undefined }));
        }
      },
    );
  };

  useEffect(() => {
    mounted.current = true;
    (async () => {
      try {
        const context = await loadContext(api, machine.uuid);
        const prepared = await prepareAllow(context, { shell: row.shell, command: row.command, ...(row.typed === true ? { typed: true } : {}), ...(renewal !== undefined ? { renewal } : {}), ...(row.inputDecl !== undefined ? { input: row.inputDecl } : {}) }, Math.floor(Date.now() / 1000));
        if (!mounted.current) {
          return;
        }
        // A permanent entry already there: nothing to sign (an entry with limits is renewed by the choice, checked again when signing).
        if (!prepared.changed) {
          // Another machine: this is the copy held here, not the policy read from it (the read needs the key); say so, with the way to refresh it.
          const base = `${row.shell} ${JSON.stringify(row.command)} is already allowed on "${machine.name}"${context.toSelf ? '' : ` according to the copy held here, not read from it now (run \`machine admin policy refresh ${machine.name}\` if it changed elsewhere)`}: nothing to sign.`;
          if (onAlreadyAllowed === undefined) {
            setPhase({ kind: 'info', message: `${base} The list catches up at its next refresh.` });
            return;
          }
          // The owner removes what is obsolete now (a request notice never ends by itself): a failure is said with the way out.
          try {
            await onAlreadyAllowed();
            if (mounted.current) {
              setPhase({ kind: 'info', message: `${base} Its request notice was removed from the list.` });
            }
          } catch (e) {
            if (mounted.current) {
              setPhase({ kind: 'failed', message: `${base} Its request notice could not be removed: ${dismissFailureMessage(e)}. Use Dismiss on its row.` });
            }
          }
          return;
        }
        // One click: the key of this page signs at once, with the lifetime of the card. No hint, no field, no second button.
        const lifetime = lifetimeInput(choiceRef.current);
        // The extension (route ON, present, paired) is a signer too: its window is the only confirmation.
        if (autoSign && lifetime.ok && (adminKeyHolder.current() !== null || extensionReadyIn(signerRoute.snapshot()))) {
          sign(context, lifetime, () => null);
          return;
        }
        // The hint is stored in clear: on screen before the passphrase is typed (a damaged key file stops here, with its fix).
        const hint = await readAdminKeyHint(api);
        if (mounted.current) {
          setPhase({ kind: 'ready', context, hint });
        }
      } catch (e) {
        // The refusal happens here, before any daemon route (the command text, the base, the context): it leaves ONE audit line (decision 125), and the card says so.
        const note = await reportAdminFailure(api, failedAllow({ target: machine }, row), e, 'derive');
        if (mounted.current) {
          setPhase({ kind: 'failed', message: (e as Error).message, ...(note !== undefined ? { auditNote: note } : {}) });
        }
      }
    })();
    return () => {
      mounted.current = false;
    };
    // `sign` and `autoSign` are those of the click: the check of the policy must not restart when the parent re-renders.
  }, [api, machine.uuid, machine.name, row.shell, row.command, row.typed, row.renewal, row.peer]);

  if (phase.kind === 'loading') {
    return <Notice variant="default" label="Checking the current policy..." />;
  }
  if (phase.kind === 'signing') {
    return <Notice variant="default" label={waking ?? 'Signing...'} />;
  }
  if (phase.kind === 'info' || phase.kind === 'failed') {
    return (
      <VerticalStack gap="gap-1">
        <HorizontalStack gap="gap-2" align="items-center" wrap>
          {phase.kind === 'failed' ? <ErrorNotice message={phase.message} /> : <MachineText text={phase.message} names={[machine.name]} />}
          <ButtonAction label="Close" variant="secondary" size="sm" onClick={onClose} />
        </HorizontalStack>
        {phase.kind === 'failed' && <AuditNoteLine note={phase.auditNote} />}
      </VerticalStack>
    );
  }
  const { context, hint } = phase;
  return (
    <InlineAllowForm
      label={`Allow ${row.command}`}
      hint={hint}
      busy={busy}
      error={error}
      errorNote={error === null ? null : auditNote}
      fixedChoice={choice}
      extensionIdentity={{ adminKeyId: context.adminKeyId, adminPublicKey: context.adminPublicKey }}
      onCancel={onClose}
      alternative={unavailable?.canSignOnCopy === true ? { label: `Sign on the last verified copy without reading ${machine.name}` } : undefined}
      onSubmit={(lifetime, take, via) => sign(context, lifetime, take, via === 'copy')}
    />
  );
}
