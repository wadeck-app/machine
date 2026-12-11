import React, { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { ButtonAction, Collapsible, Dialog, FieldReadOnly, Notice, Spinner, Text, VerticalStack, type FieldSecretHandle } from '@wadeck-app/dsl-ui';
import { adminKeyHolder } from '../lib/adminKeyHolder.js';
import { PassphraseRow } from './PassphraseRow.js';
import { AuditNoteLine } from './AuditNoteLine.js';
import { KeepUnlockedSelect } from './KeepUnlockedSelect.js';
import { UnlockedKeyBar } from './UnlockedKeyBar.js';
import { ExtensionSignRow } from './ExtensionSignRow.js';
import type { IdentitySource } from './ExtensionPairPanel.js';
import { useSignerRoute } from './useSignerRoute.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { useAdminKey } from './useAdminKey.js';
import { HiddenUsername } from './forks/HiddenUsername.js';
import { LabelledStack } from './forks/LabelledStack.js';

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
  onCancel: () => void;
  /**
   * True: the caller signs through `withSignerOrKey`, so with `signOnlyWithExtension` ON this dialog has NO passphrase field: the extension signs (its popup shows what, a click signs),
   * `take()` returns null and the confirm button reads "Sign with extension". False (default): ON means a blocking notice (this action cannot use the extension yet), never the passphrase.
   */
  extensionSigning?: boolean;
  /** The folder of the unpacked extension, for the install steps of the absent-extension notice (NOT BUILT on the backend: absent says where to find it). */
  extensionFolder?: string | undefined;
  /** The admin key this machine pinned (id and public key): what "Pair the extension" proposes to the extension. */
  extensionIdentity?: IdentitySource | undefined;
}

/** What the core says when the key cannot be unlocked (machine-webcrypto adminKey.ts): the same message for a wrong passphrase and a damaged file. */
const WRONG_PASSPHRASE = /wrong passphrase or damaged key file/;

/** The message the dialog shows: a wrong passphrase says what to do first (nothing was signed, retype), the message of the core follows as the detail. */
function shownMessage(message: string): string {
  return WRONG_PASSPHRASE.test(message) ? `Nothing was signed. Retype the passphrase. Detail: ${message}` : message;
}

// The form the footer submit button belongs to (HTML `form` attribute): one signing dialog is open at a time.
const FORM_ID = 'confirm-sign-form';

export function ConfirmSignModal({ title, titleContent, summary, consequence, folded, details, warning, notes = [], confirmLabel, confirmVariant = 'primary', busy = false, busyLabel = 'Signing...', confirmDisabled = false, cancelLabel = 'Cancel', error = null, errorNote = null, hint = null, needsPassphrase = true, askEveryTime = false, checkBeforeSigning, autoFocusCancel = true, children, onConfirm, onCancel, extensionSigning = false, extensionFolder, extensionIdentity }: ConfirmSignModalProps) {
  const passphrase = useRef<FieldSecretHandle>(null);
  // The height of the form, kept while busy: the form is replaced by ONE status line, and a shorter dialog would move the footer buttons.
  const body = useRef<HTMLElement | null>(null);
  const formHeight = useRef(0);
  const busyNow = useRef(busy);
  busyNow.current = busy;
  // The dialog is a portal that mounts after this component's own layout effect: the first measure is taken when the body attaches, the effect below keeps it current.
  const attachBody = useCallback((el: HTMLElement | null) => {
    body.current = el;
    if (el !== null && !busyNow.current) {
      formHeight.current = el.offsetHeight;
    }
  }, []);
  useLayoutEffect(() => {
    if (!busy && body.current !== null) {
      formHeight.current = body.current.offsetHeight;
    }
  });
  const [localError, setLocalError] = React.useState<string | null>(null);
  // Set when another field took the focus for a problem: the effect below must not pull it back to the passphrase.
  const focusTaken = useRef(false);
  const route = useSignerRoute();
  // The extension route (setting ON): no passphrase field, no page-held key. Supported only by the callers that say so; the others are blocked with the way out.
  const viaSetting = route.enabled && needsPassphrase;
  const viaExtension = viaSetting && extensionSigning;
  const extensionReady = viaExtension && route.detection?.state === 'present' && route.detection.status?.paired !== false;
  useEffect(() => {
    if (viaExtension && route.detection === null && !route.checking) void signerRoute.check();
  }, [viaExtension, route.detection, route.checking]);
  const held = useAdminKey().unlocked && !viaSetting;
  const unlocked = held && !askEveryTime;
  const compact = summary !== undefined || consequence !== undefined || folded !== undefined;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) {
      return;
    }
    const other = checkBeforeSigning?.() ?? null;
    if (viaSetting) {
      if (!extensionReady) {
        return;
      }
      if (other !== null) {
        focusTaken.current = true;
        other.focus?.();
        setLocalError(`${other.message} Nothing was signed.`);
        return;
      }
      setLocalError(null);
      onConfirm(() => null);
      return;
    }
    // Unlocked: nothing to type. The key is read again at signing time; an expiry in between is said by the signing code, with the fix.
    if (!askEveryTime && adminKeyHolder.current() !== null) {
      if (other !== null) {
        focusTaken.current = true;
        other.focus?.();
        setLocalError(`${other.message} Nothing was signed.`);
        return;
      }
      setLocalError(null);
      onConfirm(() => null);
      return;
    }
    const field = passphrase.current;
    const emptyPassphrase = field === null || field.read() === '';
    if (other !== null || emptyPassphrase) {
      // Every problem at once: fixing one and meeting the next on the following click is the slow way.
      const said = [other?.message, emptyPassphrase ? 'Enter the admin passphrase to sign.' : undefined].filter((m): m is string => m !== undefined);
      if (other !== null) {
        focusTaken.current = true;
        other.focus?.();
      }
      setLocalError(`${said.join(' ')} Nothing was signed.`);
      return;
    }
    if (field === null) {
      return;
    }
    setLocalError(null);
    onConfirm(() => {
      const value = field.read();
      field.clear();
      return value;
    });
  };

  const shown = localError ?? error;
  // The note belongs to the error of the flow, not to a local one (an empty passphrase): it says nothing about a failure that was never attempted.
  const note = localError === null ? <AuditNoteLine note={errorNote} /> : null;
  // An error (wrong passphrase, empty field) puts the focus back where the person retypes: the field is inert while busy, so this runs once it is usable again.
  useEffect(() => {
    if (shown !== null && !busy) {
      if (focusTaken.current) {
        // A field to fix (the name) took the focus when the problem was told: the passphrase keeps it for the next time.
        focusTaken.current = false;
        return;
      }
      passphrase.current?.focus();
    }
  }, [shown, busy]);
  const content = (
    <LabelledStack ref={attachBody} direction="block" testId="sign-body" {...(busy && formHeight.current > 0 ? { minHeightPx: formHeight.current } : {})}>
    <VerticalStack gap="gap-3">
      {/* While busy the form is replaced by ONE status line. The fields stay MOUNTED (plain `hidden`, not unmounted): the caller took the passphrase already, and the focus effect above refocuses the field after an error. */}
      {busy && (
        <LabelledStack direction="block" testId="busy-line">
          <Spinner size="sm" label={viaExtension ? 'Waiting for the extension window...' : busyLabel} />
        </LabelledStack>
      )}
      <LabelledStack direction="block" hidden={busy}>
        <VerticalStack gap="gap-3">
          {compact ? (
            <>
              {summary !== undefined && (
                <LabelledStack as="p" direction="block">
                  <Text tone="muted" size="sm" text={summary} />
                </LabelledStack>
              )}
              {children}
              {consequence !== undefined && (
                <LabelledStack as="p" direction="block" testId="consequence">
                  <Text size="sm" text={consequence} />
                </LabelledStack>
              )}
              {(folded !== undefined || (needsPassphrase && !unlocked && !askEveryTime && !viaSetting)) && (
                <Collapsible title="Details">
                  <VerticalStack gap="gap-3">
                    {folded}
                    {/* The unlock time is a setting, not a question: it sits in Details (its default, 5 min, is the one of the page chip). */}
                    {needsPassphrase && !unlocked && !askEveryTime && !viaSetting && <KeepUnlockedSelect busy={busy} />}
                  </VerticalStack>
                </Collapsible>
              )}
            </>
          ) : (
            <>
              {details.map(d => (
                <FieldReadOnly key={d.label} label={d.label} value={d.value} mono />
              ))}
              {notes.map((n, i) => (
                <Notice key={i} variant="default" label={n} />
              ))}
              {children}
              {needsPassphrase && warning !== '' && <Notice variant="warning" label={warning} />}
            </>
          )}
        </VerticalStack>
      </LabelledStack>
      <LabelledStack as="form" direction="block" id={FORM_ID} onSubmit={submit}>
        <VerticalStack gap="gap-3">
          <LabelledStack direction="block" hidden={busy}>
            <VerticalStack gap="gap-3">
              {needsPassphrase && unlocked && !compact && !viaSetting && <UnlockedKeyBar />}
              {viaSetting && <ExtensionSignRow supported={extensionSigning} extensionFolder={extensionFolder} identity={extensionIdentity} />}
              {needsPassphrase && !unlocked && !viaSetting && (
                <>
                  {/* Same fixed username as the unlock form: the browser offers ONE saved login for the admin passphrase, never the app-core PIN. */}
                  <HiddenUsername username="machine-admin" name="machine-admin-username" />
                  <PassphraseRow passphrase={passphrase} hint={hint} busy={busy} showKeep={!askEveryTime && !compact} />
                </>
              )}
              {/* The alert about the passphrase has its place reserved (two lines): when it appears the buttons below do not jump, which would move them under the pointer. */}
              {needsPassphrase && !compact ? (
                <LabelledStack direction="block" reserve testId="alert-slot">
                  {shown !== null && <Notice variant="danger" label={shownMessage(shown)} />}
                  {shown !== null && note}
                </LabelledStack>
              ) : (
                shown !== null && (
                  <>
                    <Notice variant="danger" label={shownMessage(shown)} />
                    {note}
                  </>
                )
              )}
            </VerticalStack>
          </LabelledStack>
        </VerticalStack>
      </LabelledStack>
    </VerticalStack>
    </LabelledStack>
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
          <ButtonAction label={needsPassphrase ? cancelLabel : 'Close'} variant="secondary" onClick={onCancel} disabled={busy} autoFocus={autoFocusCancel || !needsPassphrase} />
          {needsPassphrase && <ButtonAction type="submit" form={FORM_ID} label={viaExtension ? 'Sign with extension' : confirmLabel} variant={confirmVariant} disabled={busy || confirmDisabled || viaSetting && !extensionReady} />}
        </>
      }
      // Escape, the cross and the backdrop ask to close: not while the signature is made (the buttons are off too).
      onOpenChange={(open) => {
        if (!open && !busy) {
          onCancel();
        }
      }}
    >
      {content}
    </Dialog>
  );
}
