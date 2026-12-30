import React, { useCallback, useEffect, useState } from 'react';
import { HeaderActions, Tooltip } from '@wadeck-app/dsl-ui';
import type { KeepChoice } from '../lib/adminKeyHolder.js';
import { msUntilNextChange, spokenCountdown } from '../lib/keyChipTime.js';
import { LabelledStack } from './forks/LabelledStack.js';
import { KeyChipMenu } from './KeyChipMenu.js';
import { KeyChipTrigger } from './KeyChipTriggers.js';

const PILL_TIP = 'The admin key stays in this page only; it locks when the time runs out, on Lock, or on reload';

// The clock of the chip: drawn again at the next step boundary of the time (msUntilNextChange: every 5 minutes, then at the last minute), never per second. The
// time is read at each draw, so a draw for another reason (the menu opens) is never stale. `read` forces a draw (focus, pointer): the accessible name then holds the exact time.
function useKeyClock(expiresAt: number, active: boolean): { now: number; read: () => void } {
  const [tick, setTick] = useState(0);
  const read = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    if (!active) {
      return undefined;
    }
    const delay = msUntilNextChange(expiresAt - Date.now());
    if (delay === null) {
      return undefined;
    }
    const id = setTimeout(read, delay);
    return () => clearTimeout(id);
  }, [active, expiresAt, tick, read]);
  return { now: Date.now(), read };
}

// The tooltip of the chip: the EXACT time left (read again when the pointer enters, see useKeyClock), the clock time of the lock, then what the key is.
export function chipTip(expiresAt: number, now: number): string {
  const at = new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(expiresAt));
  return `Locks in ${spokenCountdown(expiresAt - now)} (at ${at}). ${PILL_TIP}`;
}

export function UnlockedKeyChip({ expiresAt, keep, drawn }: { expiresAt: number; keep: KeepChoice; drawn: boolean }) {
  const { now, read } = useKeyClock(expiresAt, drawn);
  if (!drawn) {
    return null;
  }
  return (
    <HeaderActions>
      {/* Pushed to the end of the row of the shell, never squeezed by a long page subtitle. */}
      <LabelledStack direction="block" testId="unlocked-key-chip" pushEnd noShrink>
        {/* The tooltip wraps the TRIGGER only: the menu is portaled but still a React child, so a focus inside it (the first item) would reopen the card over the menu.
            The exact time left is read at each draw, and `read` draws again when the pointer or the focus enters the trigger, before the card opens. */}
        <KeyChipMenu
          keep={keep}
          trigger={
            <Tooltip content={chipTip(expiresAt, now)} maxWidth="md" side="bottom" align="end">
              <KeyChipTrigger expiresAt={expiresAt} now={now} onRead={read} />
            </Tooltip>
          }
        />
      </LabelledStack>
    </HeaderActions>
  );
}
