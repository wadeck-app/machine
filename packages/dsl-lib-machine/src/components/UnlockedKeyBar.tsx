import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ButtonAction, HorizontalStack, Notice, useTickingClock, VerticalStack } from '@wadeck-app/dsl-ui';
import { adminKeyHolder, formatCountdown } from '../lib/adminKeyHolder.js';
import { LabelledStack } from './forks/LabelledStack.js';
import { UnlockedKeyChip } from './UnlockedKeyChip.js';
import { useAdminKey } from './useAdminKey.js';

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

// The badge of the held admin key (decision 92): "Admin key unlocked, locks in 4:32" and Lock now. Nothing at all while the key is locked. It reads the
// holder only; unmounting it (another page of the module) never locks the key.

export interface UnlockedKeyBarProps {
  /** `bar` (default): the boxed badge of a dialog. `chip`: one small chip "Key unlocked 4:32" with Lock, for the header of a page (shown once, not in every card). */
  variant?: 'bar' | 'chip';
}

export function UnlockedKeyBar({ variant = 'bar' }: UnlockedKeyBarProps) {
  const { unlocked, expiresAt, keep } = useAdminKey();
  const pageHasPill = useSyncExternalStore(subscribePills, hasPill);
  const isPill = variant === 'chip';
  // The bar (dialogs and inline prompts) ticks once per second while a key is held. The chip owns its clock (UnlockedKeyChip), stepped every 5 minutes.
  const now = useTickingClock({ active: unlocked && !isPill, intervalMs: 1000 });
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
    return <UnlockedKeyChip expiresAt={expiresAt} keep={keep} drawn={drawsChip} />;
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
