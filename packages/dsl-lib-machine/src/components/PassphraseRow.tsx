import React from 'react';
import { FieldSecret, type FieldSecretHandle } from '@wadeck-app/dsl-ui';
import { hintHelpText } from '../lib/passphraseHint.js';
import { KeepUnlockedSelect } from './KeepUnlockedSelect.js';

// The ONE place where the admin passphrase field and "Keep unlocked for" sit side by side (inline Allow card, Allow dialog, unlock form). Both are standard dsl-ui fields of the
// same default size (38 px), put in ONE grid row with `items-start`: the two labels share a top, so do the two boxes, whatever sits under the left one (its hint) and without
// any wrapper that adds padding or border to the select. The hint grows the left cell only. The buttons are NOT part of the row: they belong to the footer of the surface.

export interface PassphraseRowProps {
  /** Handle of the passphrase field: the owner reads and clears it (FieldSecret is uncontrolled). */
  passphrase: React.Ref<FieldSecretHandle>;
  /** The admin key hint (readable without the passphrase). Absent: none is stored. */
  hint?: string | null | undefined;
  busy?: boolean;
  /** False: the passphrase is asked at every use, so there is nothing to choose and the field takes the whole row. */
  showKeep?: boolean;
}

export function PassphraseRow({ passphrase, hint, busy = false, showKeep = true }: PassphraseRowProps) {
  return (
    <div data-testid="passphrase-row" className={`grid items-start gap-3 ${showKeep ? 'grid-cols-[minmax(12rem,1fr)_10rem]' : 'grid-cols-1'}`}>
      {/* FieldSecret is uncontrolled: the passphrase lives in its input only, read by the owner and cleared at once. */}
      <FieldSecret ref={passphrase} id="machine-admin-passphrase" label="Admin passphrase" {...hintHelpText(hint)} name="machine-admin-passphrase" autoComplete="current-password" disabled={busy} />
      {showKeep && <KeepUnlockedSelect busy={busy} />}
    </div>
  );
}
