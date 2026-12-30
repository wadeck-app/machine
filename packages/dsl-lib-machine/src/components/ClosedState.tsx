import React from 'react';
import { ButtonAction, HorizontalStack, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { CommandNotice } from './CommandNotice.js';

export function ClosedState({ why, busy, running, onOpen }: { why: string | undefined; busy: boolean; running: boolean; onOpen: () => void }) {
  return (
    <VerticalStack gap="gap-2">
      {why === undefined ? (
        <Text size="sm" text="Opens a 15-minute window on this machine and gives you a 4-digit PIN: type the PIN on the new machine." />
      ) : (
        <CommandNotice variant={why.startsWith('Closed after 3') ? 'warning' : 'info'} label={why} />
      )}
      <HorizontalStack gap="gap-2" align="items-center" wrap>
        {/* Not while an approval runs: a new window drops the machine whose documents are being sent. */}
        <ButtonAction label={why === undefined ? 'Open acceptance window' : 'Open a new window'} variant="primary" size="sm" loading={busy} disabled={running} onClick={onOpen} />
      </HorizontalStack>
    </VerticalStack>
  );
}
