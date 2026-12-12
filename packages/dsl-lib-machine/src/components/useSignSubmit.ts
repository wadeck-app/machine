import React, { useEffect, useRef, useState } from 'react';
import type { FieldSecretHandle } from '@wadeck-app/dsl-ui';
import { adminKeyHolder } from '../lib/adminKeyHolder.js';

export interface SignSubmitInput {
  busy: boolean;
  /** The extension route is on (setting ON): no passphrase, no page-held key. */
  viaSetting: boolean;
  extensionReady: boolean;
  askEveryTime: boolean;
  checkBeforeSigning: (() => { message: string; focus?: () => void } | null) | undefined;
  onConfirm: (take: () => string | null) => void;
  passphrase: React.RefObject<FieldSecretHandle | null>;
  /** The failure of the flow: shown unless a local one (an empty passphrase, another field to fix) replaces it. */
  error: string | null;
}

/**
 * The submit of the confirmation form: what is checked before anything is signed (the other fields, the passphrase), the local error that says it, and the focus that goes back
 * where the person retypes. `take` handed to `onConfirm` returns the passphrase ONCE and empties the field (null when the extension or the unlocked key signs).
 */
export function useSignSubmit({ busy, viaSetting, extensionReady, askEveryTime, checkBeforeSigning, onConfirm, passphrase, error }: SignSubmitInput) {
  const [localError, setLocalError] = useState<string | null>(null);
  // Set when another field took the focus for a problem: the effect below must not pull it back to the passphrase.
  const focusTaken = useRef(false);

  // Called by FormScope, which has already prevented the native submit.
  const submit = () => {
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
  }, [shown, busy, passphrase]);

  return { submit, shown, localError };
}
