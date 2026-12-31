import React, { useEffect, useRef } from 'react';
import { ButtonAction, Dialog, type FieldSecretHandle } from '@wadeck-app/dsl-ui';
import { AuditNoteLine } from './AuditNoteLine.js';
import { ConfirmSignBody, FORM_ID } from './ConfirmSignBody.js';
import type { IdentitySource } from './ExtensionPairPanel.js';
import { useSignerRoute } from './useSignerRoute.js';
import { usePendingExtensionAsk } from './usePendingExtensionAsk.js';
import { cancelPendingExtensionAsks } from '../lib/signer/bodySigner.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { extensionUsableIn } from '../lib/signer/extensionReady.js';
import { useAdminKey } from './useAdminKey.js';
import { useKeptFormHeight } from './useKeptFormHeight.js';
import { useSignSubmit } from './useSignSubmit.js';

// A confirmation dialog that asks for the admin passphrase (decision 76), built on the standard Dialog of dsl-ui (focus trap, Escape, backdrop, "Close dialog"). Used by the buttons that widen rights (the Allow button of the Requests page;
// approve and revoke later). It is NOT a registry component on purpose (no @registryCategory): it can never be wired from a view, so the passphrase
// it reads can only go to the code that renders it.
//
// The passphrase lives in the input element only. `onConfirm` receives `take`, which returns it ONCE and empties the field at the same time, so the
// string exists only in the caller's local variable for the duration of one signature. It is never kept in state or a ref, and never shown.
//
// While the admin key is unlocked in this page (adminKeyHolder, decision 92) there is no passphrase field: the summary and the warning stay, one click
// signs, and `take()` returns null (the signing code then uses the held key).

export interface ConfirmSignModalProps {
  /** Plain text (the Dialog title is a string). */
  title: string;
  /** What is about to happen, as rows (machine, shell, exact command ...). Values are shown as given, in a monospace read-only field. */
  details: Array<{ label: string; value: string }>;
  /** Why this needs care (what it widens). Shown above the passphrase field. */
  warning: string;
  /** Free text under the details (version change, who is not affected ...). */
  notes?: string[];
  /**
   * COMPACT layout (decision 124), used when any of `summary`, `consequence`, `folded` is given: `details`, `notes` and `warning` are NOT drawn. Order: `summary` (one muted
   * line), `children` (the one choice), `consequence` (one plain sentence, no colour), `folded` (ONE folded "Details"), then the passphrase, and no unlocked bar (the chip of the page says it).
   */
  summary?: string;
  consequence?: string;
  /** The content of the folded Details; absent: no fold. */
  folded?: React.ReactNode;
  /** Replaces the heading text (the command in monospace); `title` stays the accessible name. */
  titleContent?: React.ReactNode;
  /** What the confirm button says: "Sign and <verb>" (one pattern for every dialog that signs). */
  confirmLabel: string;
  /** `danger` for an action that destroys something (a revocation): the red button, not the primary one. Default `primary`. */
  confirmVariant?: 'primary' | 'danger';
  /** True while the signature is made or the documents are sent: the form is replaced by one status line and the buttons are disabled (the confirm button keeps its label). */
  busy?: boolean;
  /** The short status line shown while `busy` (default "Signing..."). Never a long sentence. */
  busyLabel?: string;
  /** True: the confirm button is off (a value that cannot be signed: the caller says why next to the field). Default false. */
  confirmDisabled?: boolean;
  /** What the secondary button says when a passphrase is asked (default "Cancel"; "Close" for a form that only closes). */
  cancelLabel?: string;
  /** The last failure, shown in the dialog with the way to proceed. */
  error?: string | null;
  /**
   * Under the error: whether that failure was recorded in the audit log of this machine (decision 125). A recorded failure is a short MUTED line (no colour: it is
   * not a second problem); a failure that could not be recorded is a warning sentence with the cause (never silent).
   */
  errorNote?: { recorded: boolean; text: string } | null;
  /** Extra controls under the notes (the lifetime choice of the Allow dialog). They are not part of the passphrase form. */
  children?: React.ReactNode;
  /** The hint of the admin key (readable without the passphrase), shown above the field. Absent: none is stored. */
  hint?: string | null;
  /** False: nothing to sign (already allowed, load failure): the dialog only informs, with a Close button. */
  needsPassphrase?: boolean;
  /**
   * True: the passphrase is asked at EVERY confirmation, whatever the holder keeps: no "Keep unlocked for", no unlocked bar, no one-click signing, and `take()` never
   * returns null. For the actions whose key must never outlive the one signature (approving a machine, decision of #146: no unlock window).
   */
  askEveryTime?: boolean;
  /**
   * What is wrong with the OTHER fields of the dialog (an empty or refused name), checked when the person presses the confirm button BEFORE the passphrase is read. Its
   * message and the empty passphrase are told together, in one alert ("Type the new name first. Enter the admin passphrase to sign. Nothing was signed."), and `focus`
   * (the first field to fix) takes the focus. Absent or null: nothing else to check.
   */
  checkBeforeSigning?: () => { message: string; focus?: () => void } | null;
  /** False: Cancel does not take the initial focus (a dialog whose first field does, with its own ref). Default true: Enter without thinking must never sign. */
  autoFocusCancel?: boolean;
  /** Called with `take` when the person confirms; `take()` returns the typed passphrase and empties the field, or null when the admin key is unlocked in this page (no passphrase then). */
  onConfirm: (take: () => string | null) => void;
  /**
   * A second way to sign, offered only in the state where it can work (MACH-174: a machine could not be read and a copy is held here): its own button next to the confirm one, the
   * same key, the same passphrase field; it calls its own `onConfirm`. The confirm button then reads `retryLabel` ("Read again and allow") when given.
   */
  alternative?: { label: string; onConfirm: (take: () => string | null) => void; retryLabel?: string };
  onCancel: () => void;
  /**
   * True: the caller signs through `withSignerOrKey`, so with `signOnlyWithExtension` ON this dialog has NO passphrase field: the extension signs (its popup shows what, a click signs),
   * `take()` returns null and the confirm button reads "Review in extension". False (default): ON means a blocking notice (this action cannot use the extension yet), never the passphrase.
   */
  extensionSigning?: boolean;
  /**
   * With `extensionSigning` and the extension route on: open the extension window by itself, ONCE, as soon as it is usable (MACH-305). Only for a dialog with nothing to choose or type (the
   * popup is then the one place of decision, and shows what is signed). If the window is dismissed or fails, the button ("Review in extension") starts it again.
   */
  autoStartExtension?: boolean;
  /** The folder of the unpacked extension, for the install steps of the absent-extension notice (the module backend answers it at GET /extension-install; absent: the notice says where to find it). */
  extensionFolder?: string | undefined;
  /** The admin key this machine pinned (id and public key): what "Pair the extension" proposes to the extension. */
  extensionIdentity?: IdentitySource | undefined;
}

export function ConfirmSignModal({ title, titleContent, summary, consequence, folded, details, warning, notes = [], confirmLabel, confirmVariant = 'primary', busy = false, busyLabel = 'Signing...', confirmDisabled = false, cancelLabel = 'Cancel', error = null, errorNote = null, hint = null, needsPassphrase = true, askEveryTime = false, checkBeforeSigning, autoFocusCancel = true, children, onConfirm, alternative, onCancel, extensionSigning = false, autoStartExtension = false, extensionFolder, extensionIdentity }: ConfirmSignModalProps) {
  const passphrase = useRef<FieldSecretHandle>(null);
  // Which of the two sign buttons was pressed: read by the one submit handler.
  const viaAlternative = useRef(false);
  const { attachBody, heightPx } = useKeptFormHeight(busy);
  const route = useSignerRoute();
  // The extension route (setting ON): no passphrase field, no page-held key. Supported only by the callers that say so; the others are blocked with the way out.
  const viaSetting = route.enabled && needsPassphrase;
  const viaExtension = viaSetting && extensionSigning;
  const extensionReady = viaExtension && extensionUsableIn(route);
  // The default is off for an extension that is not paired: the passphrase field then says why (never a silent fallback, MACH-338).
  const unpaired = extensionSigning && needsPassphrase && !route.enabled && route.detection?.state === 'present' && route.detection.status?.paired === false;
  useEffect(() => {
    if (viaExtension && route.detection === null && !route.checking) {
      void signerRoute.check();
    }
  }, [viaExtension, route.detection, route.checking]);
  // Waiting for the extension window: the person can give up (the ask is rejected at once, nothing is signed). While the passphrase signs, or the documents are posted, there is nothing to stop.
  const waitingForExtension = usePendingExtensionAsk();
  const cancellable = !busy || (viaExtension && waitingForExtension);
  const cancel = () => {
    if (busy) {
      cancelPendingExtensionAsks();
    } else {
      onCancel();
    }
  };
  const held = useAdminKey().unlocked && !viaSetting;
  const unlocked = held && !askEveryTime;
  const compact = summary !== undefined || consequence !== undefined || folded !== undefined;

  const { submit, shown, localError } = useSignSubmit({ busy, viaSetting, extensionReady, askEveryTime, checkBeforeSigning, onConfirm: (take) => {
      const alt = viaAlternative.current;
      viaAlternative.current = false;
      if (alt && alternative !== undefined) {
        alternative.onConfirm(take);
      } else {
        onConfirm(take);
      }
    }, passphrase, error });
  // The note belongs to the error of the flow, not to a local one (an empty passphrase): it says nothing about a failure that was never attempted.
  const note = localError === null ? <AuditNoteLine note={errorNote} /> : null;
  // Once per opening: a failure or a dismissed window never restarts by itself (the person decides to retry with the button).
  const autoStarted = useRef(false);
  useEffect(() => {
    if (autoStartExtension && extensionReady && !busy && !confirmDisabled && !autoStarted.current) {
      autoStarted.current = true;
      submit();
    }
  });
  const content = (
    <ConfirmSignBody
      busy={busy}
      busyLabel={busyLabel}
      viaSetting={viaSetting}
      viaExtension={viaExtension}
      extensionSigning={extensionSigning}
      extensionFolder={extensionFolder}
      extensionIdentity={extensionIdentity}
      unpaired={unpaired}
      needsPassphrase={needsPassphrase}
      askEveryTime={askEveryTime}
      unlocked={unlocked}
      compact={compact}
      summary={summary}
      consequence={consequence}
      folded={folded}
      details={details}
      notes={notes}
      warning={warning}
      hint={hint}
      passphrase={passphrase}
      shown={shown}
      note={note}
      attachBody={attachBody}
      minHeightPx={heightPx}
      onSubmit={submit}
    >
      {children}
    </ConfirmSignBody>
  );
  return (
    <Dialog
      // The Dialog takes its initial focus (the button marked autoFocus) when it opens only: a new key opens it again when it turns informational (the result view), so the focus
      // goes to Close instead of falling to the page body when the confirm button, which had it, goes away.
      key={needsPassphrase ? 'asks' : 'informs'}
      open
      title={title}
      {...(titleContent !== undefined ? { titleContent } : {})}
      size="lg"
      // The footer bar of the Dialog (themed divider); the submit button belongs to the form through its `form` attribute, so Enter in the passphrase field still signs.
      actions={
        <>
          {/* Cancel is the default focus (autoFocus): Enter without thinking must never sign. */}
          <ButtonAction label={needsPassphrase ? cancelLabel : 'Close'} variant="secondary" onClick={cancel} disabled={!cancellable} autoFocus={autoFocusCancel || !needsPassphrase} />
          {needsPassphrase && alternative !== undefined && <ButtonAction type="submit" form={FORM_ID} label={alternative.label} variant="secondary" disabled={busy || confirmDisabled || viaSetting && !extensionReady} onClick={() => { viaAlternative.current = true; }} />}
          {needsPassphrase && <ButtonAction type="submit" form={FORM_ID} label={viaExtension ? 'Review in extension' : alternative?.retryLabel ?? confirmLabel} variant={confirmVariant} disabled={busy || confirmDisabled || viaSetting && !extensionReady} />}
        </>
      }
      // Escape, the cross and the backdrop ask to close: not while the signature is made (the buttons are off too).
      onOpenChange={(open) => {
        if (!open && cancellable) {
          cancel();
        }
      }}
    >
      {content}
    </Dialog>
  );
}
