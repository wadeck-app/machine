import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ButtonAction, HeaderActions, HorizontalStack, Notice, Tooltip, VerticalStack } from '@wadeck-app/dsl-ui';
import { adminKeyHolder, formatCountdown, type KeepChoice } from '../lib/adminKeyHolder.js';
import { LabelledStack } from './forks/LabelledStack.js';
import { KeyChipMenu } from './KeyChipMenu.js';
import { KeyChipTrigger } from './KeyChipTriggers.js';
import { msUntilNextChange, spokenCountdown } from '../lib/keyChipTime.js';
// The indicator exists once per page: while a pill is mounted, a bar (the dialogs and inline prompts) only says that no passphrase is needed.
// The chips mounted in the page, in mount order: only the first one is drawn (a page that writes two shows one).
const pills: symbol[] = [];
const pillListeners = new Set<() => void>();
const pillsChanged = () => pillListeners.forEach((l) => l());
const subscribePills = (l: () => void) => {
  pillListeners.add(l);
  return () => void pillListeners.delete(l);
};
const hasPill = () => pills.length > 0;
const firstPill = (): symbol | undefined => pills[0];

const PILL_TIP = 'The admin key stays in this page only; it locks when the time runs out, on Lock, or on reload';
import { useAdminKey } from './useAdminKey.js';

// The badge of the held admin key (decision 92): "Admin key unlocked, locks in 4:32" and Lock now. Nothing at all while the key is locked. It reads the
// holder only; unmounting it (another page of the module) never locks the key.

export interface UnlockedKeyBarProps {
  /** `bar` (default): the boxed badge of a dialog. `chip`: one small chip "Key unlocked 4:32" with Lock, for the header of a page (shown once, not in every card). */
  variant?: 'bar' | 'chip';
}

export function UnlockedKeyBar({ variant = 'bar' }: UnlockedKeyBarProps) {
  const { unlocked, expiresAt, keep } = useAdminKey();
  const [now, setNow] = useState(() => Date.now());
  const pageHasPill = useSyncExternalStore(subscribePills, hasPill);
  const isPill = variant === 'chip';
  const me = useRef(Symbol('key chip')).current;
  const drawsChip = useSyncExternalStore(subscribePills, firstPill) === me;
  useEffect(() => {
    if (!isPill) {
      return undefined;
    }
    pills.push(me);
    pillsChanged();
    return () => {
      pills.splice(pills.indexOf(me), 1);
      pillsChanged();
    };
  }, [isPill, me]);

  // The bar (dialogs and inline prompts) ticks once per second while a key is held. The chip owns its clock (useKeyClock), stepped every 5 minutes.
  useEffect(() => {
    if (!unlocked || isPill) {
      return undefined;
    }
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [unlocked, isPill, expiresAt]);

  // The pill tells a screen reader once that the key locked (the countdown itself is not announced).
  const wasUnlocked = useRef(false);
  const [lockedSinceMount, setLockedSinceMount] = useState(false);
  useEffect(() => {
    if (unlocked) {
      wasUnlocked.current = true;
      setLockedSinceMount(false);
    } else if (wasUnlocked.current) {
      wasUnlocked.current = false;
      setLockedSinceMount(true);
    }
  }, [unlocked]);

  if (!unlocked || expiresAt === null) {
    if (variant === 'chip' && lockedSinceMount) {
      return (
        <LabelledStack as="span" direction="block" role="status" live srOnly>
          Admin key locked
        </LabelledStack>
      );
    }
    return null;
  }
  if (variant === 'chip') {
    // The pill lives in the header actions slot of the host (the breadcrumb row of app-core): no measuring, no fixed offset.
    return <KeyChip expiresAt={expiresAt} keep={keep} drawn={drawsChip} />;
  }
  if (pageHasPill) {
    return <Notice variant="default" label="No passphrase needed: the admin key is unlocked in this page." />;
  }
  return (
    <VerticalStack gap="gap-0" data-testid="unlocked-key-bar">
      <HorizontalStack gap="gap-2" align="items-center">
        <Notice variant="success" label={`Admin key unlocked, locks in ${formatCountdown(expiresAt - now)}`} />
        <ButtonAction label="Lock now" variant="secondary" size="sm" onClick={() => adminKeyHolder.lock()} />
      </HorizontalStack>
    </VerticalStack>
  );
}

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
  const at = new Date(expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return `Locks in ${spokenCountdown(expiresAt - now)} (at ${at}). ${PILL_TIP}`;
}

function KeyChip({ expiresAt, keep, drawn }: { expiresAt: number; keep: KeepChoice; drawn: boolean }) {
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
          expiresAt={expiresAt}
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
