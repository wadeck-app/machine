import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ButtonAction, HeaderActions, HorizontalStack, Notice, useAbExperiments, useAbTest, useRegisterAbTests } from '@wadeck-app/dsl-ui';
import { adminKeyHolder, formatCountdown, type KeepChoice } from '../lib/adminKeyHolder.js';
import { KeyChipA, KeyChipB, KeyChipC, KeyChipD, KeyChipE, type KeyChipVariant } from './KeyChipVariants.js';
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

  // One tick per second, only while a key is held.
  useEffect(() => {
    if (!unlocked) {
      return undefined;
    }
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [unlocked, expiresAt]);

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
        <span role="status" aria-live="polite" className="sr-only">
          Admin key locked
        </span>
      );
    }
    return null;
  }
  if (variant === 'chip') {
    // The pill lives in the header actions slot of the host (the breadcrumb row of app-core): no measuring, no fixed offset.
    return <KeyChip expiresAt={expiresAt} now={now} keep={keep} drawn={drawsChip} />;
  }
  if (pageHasPill) {
    return <Notice variant="default" label="No passphrase needed: the admin key is unlocked in this page." />;
  }
  return (
    <div data-testid="unlocked-key-bar">
      <HorizontalStack gap="gap-2" align="items-center">
        <Notice variant="success" label={`Admin key unlocked, locks in ${formatCountdown(expiresAt - now)}`} />
        <ButtonAction label="Lock now" variant="secondary" size="sm" onClick={() => adminKeyHolder.lock()} />
      </HorizontalStack>
    </div>
  );
}

const KEEP_CHIP_OPTIONS = {
  A: { label: 'A: quick menu', hint: 'A menu: Unlocked until, Extend by 5 min, the durations with a check, Ask every time, Lock now. One click applies and closes.' },
  B: { label: 'B: segmented', hint: 'Time left bar, one toggle per duration (1m 5m 15m 30m 1h Every time), one muted line, Lock now.' },
  C: { label: 'C: one select', hint: 'Auto-lock after: one select applied on change, one muted line, a Lock now link. The smallest.' },
  D: { label: 'D: sudo card', hint: 'Notice Unlocked until, Extend by 5 min, Lock now, and the select folded under Auto-lock settings.' },
  E: { label: 'E: switch + steps', hint: 'A switch for holding the key between signatures, a stepped slider of durations, Lock now.' },
} as const;

const CHIP_OF = { A: KeyChipA, B: KeyChipB, C: KeyChipC, D: KeyChipD, E: KeyChipE } as const;

// The variants are an A/B test of the dock of the host (dev only, `dev --ab-tests`): the host does not run experiments in production, and the chip is then
// the reference variant A whatever a browser stored.
function useKeyChipVariant(): KeyChipVariant {
  const host = useAbExperiments();
  const test = useAbTest<KeyChipVariant>({ id: 'keychip', label: 'Key chip', initial: 'A', options: KEEP_CHIP_OPTIONS });
  useRegisterAbTests([test]);
  return host?.enabled ? test.value : 'A';
}

function KeyChip({ expiresAt, now, keep, drawn }: { expiresAt: number; now: number; keep: KeepChoice; drawn: boolean }) {
  const variant = useKeyChipVariant();
  if (!drawn) {
    return null;
  }
  const props = { expiresAt, now, keep, badgeVariant: expiresAt - now < 60_000 ? ('warning' as const) : ('success' as const) };
  return (
    <HeaderActions>
      {/* Pushed to the end of the row of the shell, never squeezed by a long page subtitle. */}
      <div data-testid="unlocked-key-chip" title={PILL_TIP} className="ml-auto shrink-0">
        {React.createElement(CHIP_OF[variant], props)}
      </div>
    </HeaderActions>
  );
}
