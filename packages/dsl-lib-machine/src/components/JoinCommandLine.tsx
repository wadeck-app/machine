import React, { useState } from 'react';
import { ButtonAction, HorizontalStack, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { joinCommand } from '../lib/introductionFlow.js';

/** The command to type on the new machine with its Copy button AFTER it (beside it, never above). A failed copy says why and what to do. */
export function JoinCommandLine({ address }: { address: string }) {
  const command = joinCommand(address);
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  const copy = async (): Promise<void> => {
    try {
      if (navigator.clipboard === undefined) {
        throw new Error('this browser gives the page no clipboard');
      }
      await navigator.clipboard.writeText(command);
      setNote({ ok: true, text: 'Command copied.' });
    } catch (e) {
      setNote({ ok: false, text: `Could not copy (${e instanceof Error ? e.message : String(e)}): select the command and copy it by hand.` });
    }
  };
  return (
    <VerticalStack gap="gap-1">
      <HorizontalStack gap="gap-2" align="items-center" wrap>
        <Text mono size="sm" wrap="words" text={command} />
        <ButtonAction label="Copy" ariaLabel={`Copy command for ${address}`} variant="neutral" size="xs" onClick={() => void copy()} />
      </HorizontalStack>
      {note !== undefined && <Text tone={note.ok ? 'success' : 'danger'} size="sm" text={note.text} />}
    </VerticalStack>
  );
}
