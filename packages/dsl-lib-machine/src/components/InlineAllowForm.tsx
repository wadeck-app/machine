import React, { useEffect, useRef, useState } from 'react';
import { ButtonAction, Collapsible, type FieldSecretHandle, HorizontalStack, Notice, Text } from '@wadeck-app/dsl-ui';
import { lifetimeInput, lifetimeWords, type LifetimeChoice, type LifetimeResolution } from '../lib/lifetimeChoice.js';
import { LifetimePicker } from './LifetimePicker.js';
import { adminKeyHolder } from '../lib/adminKeyHolder.js';
import { AuditNoteLine } from './AuditNoteLine.js';
import { KeepUnlockedSelect } from './KeepUnlockedSelect.js';
import { PassphraseRow } from './PassphraseRow.js';
import { useAdminKey } from './useAdminKey.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { extensionUsableIn } from '../lib/signer/extensionReady.js';
import type { IdentitySource } from './ExtensionPairPanel.js';
import { ExtensionSignRow } from './ExtensionSignRow.js';
import { ErrorNotice } from './ErrorNotice.js';
import { useSignerRoute } from './useSignerRoute.js';
import { useWakingText } from './useWakingText.js';
import { LabelledStack } from './forks/LabelledStack.js';

// The form of an Allow made in place (no modal): the lifetime, the key hint, the admin passphrase, one consequence sentence, Sign and allow / Cancel. It is NOT a
// registry component (a view can never wire it): the passphrase it reads can only go to the code that renders it.
//
// Like ConfirmSignModal, the passphrase lives in the input element only: `onSubmit` receives `take`, which returns it ONCE and empties the field.
// While the admin key is unlocked in this page (decision 92) there is no field: one click signs and `take()` returns null.
// With `signOnlyWithExtension` ON there is NO field either: the extension window shows what is signed and takes the passphrase and the click; `take()` returns null.

export interface InlineAllowFormProps {
  /** Names the form for a screen reader (the group of requests it signs). */
  label: string;
  /** The ONE plain sentence of consequence (what widens, for whom, until when), given the lifetime in words (`lifetimeWords`). Normal text, no coloured box. Absent with `fixedChoice` (the card says it in its Details). */
  consequence?: (words: string) => string;
  /** The lifetime is decided OUTSIDE the form (the select of the card): no picker, no warning, the form is only the key. */
  fixedChoice?: LifetimeChoice;
  /** The hint of the admin key (readable without the passphrase), shown above the field. Absent: none is stored. */
  hint?: string | null | undefined;
  /** The lifetime preselected (a held request runs once). */
  defaultKind?: LifetimeChoice['kind'];
  /** The whole choice preselected (a renewal starts from the limits the entry had); wins over `defaultKind`. */
  defaultChoice?: LifetimeChoice;
  /** True while the signature is made: the controls are disabled. */
  busy?: boolean;
  /** The last failure with the way to proceed; the form keeps working. */
  error?: string | null;
  /** Under the error of the flow (not under a local one): whether the failure was recorded in the audit log (decision 125). */
  errorNote?: { recorded: boolean; text: string } | null;
  /** Called with the validated lifetime and `take`; an invalid lifetime never reaches it (the field says what to write). */
  onSubmit: (lifetime: Extract<LifetimeResolution, { ok: true }>, take: () => string | null, via: 'read' | 'copy') => void;
  /** A second way to sign, offered only in the state where it can work (MACH-174: the target could not be read, a copy is held here): its own button, same key, same lifetime; `onSubmit` receives via 'copy'. */
  alternative?: { label: string };
  onCancel: () => void;
  /** The text of the cancel button. */
  cancelLabel?: string;
  /** The admin key this machine pinned (or the way to read it): what "Pair the extension" proposes when the extension route is ON and not paired. */
  extensionIdentity?: IdentitySource | undefined;
}

export function InlineAllowForm({ label, consequence, hint, defaultKind = 'once', defaultChoice, fixedChoice, busy = false, error = null, errorNote = null, onSubmit, onCancel, cancelLabel = 'Cancel', extensionIdentity, alternative }: InlineAllowFormProps) {
  // Which submit button was pressed: read by the one submit handler.
  const via = useRef<'read' | 'copy'>('read');
  const [choice, setChoice] = useState<LifetimeChoice>(defaultChoice ?? { kind: defaultKind, customKind: 'duration', customText: '' });
  const [localError, setLocalError] = useState<string | null>(null);
  const passphrase = useRef<FieldSecretHandle>(null);
  const route = useSignerRoute();
  const waking = useWakingText();
  const viaExtension = route.enabled;
  const extensionReady = viaExtension && extensionUsableIn(route);
  const { unlocked: heldHere } = useAdminKey();
  const unlocked = heldHere && !viaExtension;
  useEffect(() => {
    if (viaExtension && route.detection === null && !route.checking) {
      void signerRoute.check();
    }
  }, [viaExtension, route.detection, route.checking]);

  // The form opens to be signed: the cursor is in the passphrase field (an Enter on an empty field signs nothing).
  useEffect(() => {
    passphrase.current?.focus();
  }, []);

  const resolution = lifetimeInput(fixedChoice ?? choice);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const words = resolution.ok ? lifetimeWords(resolution.limits(nowSeconds), nowSeconds) : 'for the lifetime you enter';

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const pressed = via.current;
    via.current = 'read';
    if (busy) {
      return;
    }
    // An invalid lifetime stops here, before the passphrase is taken: the field keeps what was typed and nothing is signed.
    if (!resolution.ok) {
      setLocalError(resolution.message);
      return;
    }
    if (viaExtension) {
      if (extensionReady) {
        setLocalError(null);
        onSubmit(resolution, () => null, pressed);
      }
      return;
    }
    if (adminKeyHolder.current() !== null) {
      setLocalError(null);
      onSubmit(resolution, () => null, pressed);
      return;
    }
    const field = passphrase.current;
    if (field === null || field.read() === '') {
      setLocalError('Enter the admin passphrase to sign. Nothing was signed.');
      return;
    }
    setLocalError(null);
    onSubmit(resolution, () => {
      const value = field.read();
      field.clear();
      return value;
    }, pressed);
  };

  const shown = localError ?? error;
  return (
    <LabelledStack
      as="form"
      label={label}
      gap="2"
      ruleAbove
      onSubmit={submit}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !busy) {
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      {fixedChoice === undefined && <LifetimePicker choice={choice} onChange={setChoice} busy={busy} label="How long?" quiet />}
      {fixedChoice === undefined && consequence !== undefined && (
        <LabelledStack as="p" direction="block" testId="consequence">
          <Text size="sm" text={consequence(words)} />
        </LabelledStack>
      )}
      {viaExtension && <ExtensionSignRow supported identity={extensionIdentity} />}
      {!viaExtension && !unlocked && (
        <>
          {/* With the lifetime select on screen, the unlock time is a setting, not a question: it sits in Details. */}
          <PassphraseRow passphrase={passphrase} hint={hint} busy={busy} showKeep={fixedChoice !== undefined} />
          {fixedChoice === undefined && (
            <Collapsible title="Details">
              <LabelledStack direction="block" width="40"><KeepUnlockedSelect busy={busy} /></LabelledStack>
            </Collapsible>
          )}
        </>
      )}
      {/* The unlock of the key takes seconds: say what is happening, not only a spinner on the button. */}
      {busy && <Notice variant="default" label={waking ?? (viaExtension ? 'Waiting for the extension window to confirm.' : unlocked ? 'Signing...' : 'Signing: unlocking the key can take a few seconds.')} />}
      {shown !== null && <ErrorNotice message={shown} />}
      {shown !== null && localError === null && <AuditNoteLine note={errorNote} />}
      <HorizontalStack gap="gap-2" align="items-stretch" justify="justify-end">
        <ButtonAction label={cancelLabel} variant="secondary" size="sm" onClick={onCancel} disabled={busy} />
        {alternative !== undefined && <ButtonAction type="submit" label={alternative.label} variant="secondary" size="sm" disabled={busy || (viaExtension && !extensionReady)} onClick={() => { via.current = 'copy'; }} />}
        <ButtonAction type="submit" label={viaExtension ? 'Sign with extension' : alternative === undefined ? 'Sign and allow' : 'Read again and allow'} variant="primary" size="sm" loading={busy} disabled={busy || (viaExtension && !extensionReady)} />
      </HorizontalStack>
    </LabelledStack>
  );
}
