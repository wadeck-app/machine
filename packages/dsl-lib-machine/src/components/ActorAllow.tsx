import React, { useState } from 'react';
import { ButtonAction, Dialog, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { untilPhrase } from '../lib/allowDialogText.js';
import { choiceOfBatchOption, lifetimeInput, lifetimeWords, type LifetimeChoice } from '../lib/lifetimeChoice.js';
import type { TableRow } from '../lib/requestsTableRows.js';
import { ActorFields, messageOf } from './ActorFields.js';
import { LifetimePicker } from './LifetimePicker.js';

/** The look-alike of the Allow dialog, with the key unlocked: no passphrase field, so nothing real can be typed. */
export function ActorAllow({ rows, onClose, lifetimeId }: { rows: TableRow[]; onClose: () => void; lifetimeId: string }) {
  const [choice, setChoice] = useState<LifetimeChoice>(() => choiceOfBatchOption(lifetimeId));
  const lifetime = lifetimeInput(choice);
  const now = Math.floor(Date.now() / 1000);
  const words = lifetime.ok ? lifetimeWords(lifetime.limits(now), now) : 'for the lifetime you enter';
  const { to, shell } = rows[0] as TableRow;
  const messages = rows.map(messageOf);
  return (
    <Dialog
      open
      size="lg"
      title={`Allow ${messages.length} ${messages.length === 1 ? 'command' : 'commands'} on ${to}?`}
      onOpenChange={(open) => !open && onClose()}
      actions={
        <>
          <ButtonAction label="Cancel" variant="secondary" onClick={onClose} autoFocus />
          <ButtonAction label="Sign and allow" variant="primary" onClick={onClose} />
        </>
      }
    >
      <VerticalStack gap="gap-3">
        <Text size="sm" tone="muted" text={`Sample: nothing is signed. Shell: ${shell}`} />
        {messages.map((m) => (
          <VerticalStack key={m.command} gap="gap-1" align="items-start">
            <Text mono size="sm" wrap="anywhere" text={m.command} />
            <ActorFields message={m} rulesOnly />
          </VerticalStack>
        ))}
        <LifetimePicker choice={choice} onChange={setChoice} label="How long?" quiet />
        <Text size="sm" text={`Allowed ${untilPhrase(words)}.`} />
      </VerticalStack>
    </Dialog>
  );
}
