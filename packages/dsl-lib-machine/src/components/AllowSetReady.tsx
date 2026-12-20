import React from 'react';
import { Notice, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import type { AllowContext } from '../lib/allowFlow.js';
import type { PreparedSet } from '../lib/allowSetFlow.js';
import type { AuditNote } from '../lib/adminFailure.js';
import { ONCE_CHOICE, setAllowWhat } from '../lib/allowSetText.js';
import { InlineAllowForm } from './InlineAllowForm.js';

export interface AllowSetReadyProps {
  setName: string;
  pickedCount: number;
  declinedCount: number;
  context: AllowContext;
  prepared: PreparedSet;
  hint: string | undefined;
  /** Where the lifetime of the prepared entries comes from, in words. */
  lifetimeSentence: string;
  busy: boolean;
  error: string | null;
  errorNote: AuditNote | null;
  onCancel: () => void;
  onSubmit: (take: () => string | null) => void;
}

/** What the signature will change (policy version, entries added, renewed, skipped, declined, size), the warnings, and the form that signs it. */
export function AllowSetReady({ setName, pickedCount, declinedCount, context, prepared, hint, lifetimeSentence, busy, error, errorNote, onCancel, onSubmit }: AllowSetReadyProps) {
  const peers = prepared.peersWithOwnList.length;
  return (
    <VerticalStack gap="gap-1.5">
      <VerticalStack gap="gap-0.5" data-testid="set-summary">
        <Text size="sm" text={`Policy for "${context.target.name}": version ${prepared.fromVersion} to ${prepared.toVersion}. Adds ${prepared.added.length}${prepared.renewed > 0 ? `, renews ${prepared.renewed}` : ''}${prepared.skipped > 0 ? `, already allowed ${prepared.skipped} (skipped)` : ''}${declinedCount > 0 ? `, declines ${declinedCount}` : ''}.`} />
        {/* A definition that goes into the table with the entries (proposed by the set): the full text, as it is signed. It widens nothing by itself. */}
        {prepared.addedAliases.map((a) => (
          <VerticalStack gap="gap-0" key={a.name} data-testid={`set-added-alias-${a.name}`}>
            <Text mono size="sm" wrap="anywhere" text={`Defines <@${a.name}> = ${a.text}`} />
          </VerticalStack>
        ))}
        <Text size="sm" tone="muted" text={`Lifetime: ${lifetimeSentence}.`} />
        <Text size="sm" tone="muted" text={`${prepared.defaultCount} ${prepared.defaultCount === 1 ? 'entry' : 'entries'} allowed to every trusted peer after this change; ${prepared.sizeLine}.`} />
      </VerticalStack>
      {prepared.sizeWarning !== undefined && <Notice variant="warning" label={prepared.sizeWarning} />}
      {peers > 0 && <Notice variant="warning" label={`${peers} ${peers === 1 ? 'peer has' : 'peers have'} their own list and ${peers === 1 ? 'is' : 'are'} NOT affected by this change: the entries go to the default list.`} />}
      <InlineAllowForm
        label={`Allow ${setAllowWhat(pickedCount, prepared.addedAliases.length)} of ${setName}`}
        hint={hint}
        busy={busy}
        error={error}
        errorNote={error === null ? null : errorNote}
        fixedChoice={ONCE_CHOICE}
        extensionIdentity={{ adminKeyId: context.adminKeyId, adminPublicKey: context.adminPublicKey }}
        onCancel={onCancel}
        onSubmit={(_lifetime, take) => onSubmit(take)}
      />
    </VerticalStack>
  );
}
