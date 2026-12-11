import React from 'react';
import { FieldSecret, HorizontalStack, type FieldSecretHandle } from '@wadeck-app/dsl-ui';
import { hintHelpText } from '../lib/passphraseHint.js';
import { KeepUnlockedSelect } from './KeepUnlockedSelect.js';

// The ONE place where the admin passphrase field and "Keep unlocked for" sit side by side (inline Allow card, Allow dialog, unlock form). Both are standard dsl-ui fields of the
// same default size (38 px), put in ONE HorizontalStack grid row (`columns`) with `items-start`: the two labels share a top, so do the two boxes, whatever sits under the left one (its hint) and without
// any wrapper that adds padding or border to the select. The hint grows the left cell only. The buttons are NOT part of the row: they belong to the footer of the surface.

// The two tracks of the row (HorizontalStack `columns`): the field takes the free space (at least 12 rem), the select is exactly 10 rem. Without the select the field takes the whole row.
const KEEP_COLUMNS = [{ min: 12, max: 1, unit: 'fr' as const }, { min: 10, max: 10 }];
const FIELD_ONLY_COLUMNS = [{ min: 0, max: 1, unit: 'fr' as const }];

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
    <HorizontalStack data-testid="passphrase-row" align="items-start" gap="gap-3" columns={showKeep ? KEEP_COLUMNS : FIELD_ONLY_COLUMNS}>
      {/* FieldSecret is uncontrolled: the passphrase lives in its input only, read by the owner and cleared at once. */}
      <FieldSecret ref={passphrase} id="machine-admin-passphrase" label="Admin passphrase" {...hintHelpText(hint)} name="machine-admin-passphrase" autoComplete="current-password" username="machine-admin" disabled={busy} />
      {showKeep && <KeepUnlockedSelect busy={busy} />}
    </HorizontalStack>
  );
}
