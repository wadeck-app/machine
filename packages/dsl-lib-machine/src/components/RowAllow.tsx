import React, { useEffect, useState } from 'react';
import { ButtonAction, Card, HorizontalStack, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import type { InputDeclaration, WaitingRenewal } from '@wadeck-app/machine-core';
import { adminKeyHolder } from '../lib/adminKeyHolder.js';
import { extensionReadyIn } from '../lib/signer/extensionReady.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { ALLOW_LIFETIME_OPTIONS, rowAllowFlags } from '../lib/allowLifetimePref.js';
import type { AllowApi, AllowResult } from '../lib/allowFlow.js';
import type { CallerAsk } from '../lib/callerAsk.js';
import { choiceOfBatchOption } from '../lib/lifetimeChoice.js';
import { repeatedAskHint } from '../lib/repeatedAskHint.js';
import type { AllowDialogEvent } from './allowDialogEvent.js';
import { InlineAllow } from './InlineAllow.js';
import { LabelledStack } from './forks/LabelledStack.js';
import { GrantList } from './GrantList.js';
import { grantEntries, hintedLifetime } from '../lib/grantBlock.js';

// The Allow icon of a row, no how-long question: the lifetime is the dropdown "Allow for" of the table header. With the admin key unlocked in this page the policy is signed at once (the panel
// only shows the progress); locked, the compact passphrase form of the inline Allow shows (the extension: its Sign button). In Safer mode a flagged lifetime (permanent, 30 days, or what the caller
// asked for) needs one more click ("Confirm allow") while the key is unlocked.

export interface RowAllowProps {
  row: { shell: string; command: string; /** How many times it was refused ("105 times"): a refused row only. */ countText?: string; typed?: boolean; peer?: string; renewal?: WaitingRenewal; ask?: CallerAsk; inputDecl?: InputDeclaration };
  machine: { uuid: string; name: string };
  /** The id of the lifetime of the dropdown (an option of the batch bar). */
  lifetimeId: string;
  saferMode?: boolean;
  api: AllowApi;
  onEvent: (event: AllowDialogEvent) => void;
  onClose: () => void;
  onDone: (result: AllowResult) => void;
  /** The command is already allowed: the owner drops the obsolete request notice of the row (see InlineAllow). */
  onAlreadyAllowed?: () => Promise<void>;
}

const MAX_SHOWN = 60;

export function RowAllow({ row, machine, lifetimeId, saferMode = false, api, onEvent, onClose, onDone, onAlreadyAllowed }: RowAllowProps) {
  // Read once, at the click: the key locks itself after the signature, and the panel must not change its mind then.
  const [unlocked] = useState(() => adminKeyHolder.current() !== null);
  // The extension window is a confirmation of its own: the row goes straight to it (the flag step above only guards the key held in the page).
  const [viaExtension] = useState(() => extensionReadyIn(signerRoute.snapshot()));
  const flags = rowAllowFlags({ saferMode, unlocked, lifetimeId, ...(row.ask !== undefined ? { ask: row.ask } : {}) });
  const [confirmed, setConfirmed] = useState(flags.length === 0);
  // The card opens below the table (a long one puts it under the fold): bring it into view, whatever the way to sign (a locked key focuses its field, the key held or the extension has none).
  // The card has no ref (no markup here): the title carries a test id and the page finds it.
  useEffect(() => {
    const title = document.querySelector('[data-testid="allow-card-title"]');
    if (typeof title?.scrollIntoView === 'function') {
      title.scrollIntoView({ block: 'nearest' });
    }
  }, []);
  const label = ALLOW_LIFETIME_OPTIONS.find((o) => o.value === lifetimeId)?.label ?? lifetimeId;
  const repeatedHint = repeatedAskHint(row.countText, lifetimeId);
  const oneLine =row.command.replace(/\s+/g, ' ').trim();
  // What the caller asked as a lifetime is only reported: the lifetime of this card is the header dropdown (Q4).
  const askLine = hintedLifetime([row.ask], true).line;
  const shown = oneLine.length > MAX_SHOWN ? `${oneLine.slice(0, MAX_SHOWN)}...` : oneLine;
  return (
    <Card padding="sm">
      <VerticalStack gap="gap-2">
        <Text size="sm" data={{ testid: 'allow-card-title' }} text={`Allow ${shown} on ${machine.name} for ${label}`} />
        <GrantList machine={machine.name} entries={grantEntries([{ shell: row.shell, command: row.renewal?.entry ?? row.command, ...(row.typed === true ? { typed: true } : {}), ...(row.inputDecl !== undefined ? { input: row.inputDecl } : {}) }])} />
        {askLine !== undefined && <Text size="xs" tone="muted" data={{ testid: 'lifetime-hint' }} text={askLine} />}
        {/* The header dropdown "Allow for" stays switchable: the hint follows its value. */}
        {repeatedHint !== undefined && <Text size="xs" tone="muted" text={repeatedHint} />}
        {confirmed ? (
          <InlineAllow row={row} machine={machine} choice={choiceOfBatchOption(lifetimeId)} autoSign={unlocked || viaExtension} api={api} onEvent={onEvent} onClose={onClose} onDone={onDone} {...(onAlreadyAllowed !== undefined ? { onAlreadyAllowed } : {})} />
        ) : (
          <VerticalStack gap="gap-1">
            <LabelledStack direction="block" testId="flagged-line">
              <Text size="xs" tone="muted" text={`Flagged: ${flags.join('; ')}. A flagged lifetime needs a second click: Confirm allow signs it, Cancel signs nothing.`} />
            </LabelledStack>
            <HorizontalStack gap="gap-2" align="items-center">
              <ButtonAction label="Confirm allow" variant="primary" size="sm" onClick={() => setConfirmed(true)} />
              <ButtonAction label="Cancel" variant="secondary" size="sm" onClick={onClose} />
            </HorizontalStack>
          </VerticalStack>
        )}
      </VerticalStack>
    </Card>
  );
}
