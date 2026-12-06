import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ButtonAction, HeaderActions, HorizontalStack, Notice, useAbExperiments, useAbTest, useRegisterAbTests } from '@wadeck-app/dsl-ui';
import { adminKeyHolder, formatCountdown, type KeepChoice } from '../lib/adminKeyHolder.js';
import { KeyChipMenu } from './KeyChipMenu.js';
import { KeyChipTrigger } from './KeyChipTriggers.js';
import { msUntilNextChange, type KeyTimeVariant } from '../lib/keyChipTime.js';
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

  // The bar (dialogs and inline prompts) ticks once per second while a key is held. The chip owns its clock (useKeyClock), stepped by its time variant.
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
        <span role="status" aria-live="polite" className="sr-only">
          Admin key locked
        </span>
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
    <div data-testid="unlocked-key-bar">
      <HorizontalStack gap="gap-2" align="items-center">
        <Notice variant="success" label={`Admin key unlocked, locks in ${formatCountdown(expiresAt - now)}`} />
        <ButtonAction label="Lock now" variant="secondary" size="sm" onClick={() => adminKeyHolder.lock()} />
      </HorizontalStack>
    </div>
  );
}

const TIME_OPTIONS = {
  A: { label: 'A: every second', hint: 'The plain fix: "Unlocked 4:32" in monospace, drawn again every second. The reference.' },
  B: { label: 'B: 30 s steps', hint: 'Steps of 30 s, rounded up, with a leading ~ ("~4:30"). Drawn again every 30 s.' },
  C: { label: 'C: 1 min steps', hint: 'Whole minutes, rounded up, with a leading ~ ("~5 min"). Drawn again every minute.' },
  D: { label: 'D: words, then min', hint: 'Whole minutes ("5 min"), then "<1 min" in the warning colour under a minute. Drawn again every minute.' },
  E: { label: 'E: bar, then count', hint: 'No number: a thin bar drains (drawn every 30 s). The exact countdown "0:45" only in the last 60 s.' },
} as const;

// How the time is drawn is an A/B test of the dock of the host (dev only, `dev --ab-tests`): the host does not run experiments in production, and the time is
// then the reference A whatever a browser stored. The trigger itself is chosen (KeyChipTriggers.tsx).
function useKeyChipTime(): KeyTimeVariant {
  const host = useAbExperiments();
  const test = useAbTest<KeyTimeVariant>({ id: 'keychip-time', label: 'Key chip time', initial: 'A', options: TIME_OPTIONS });
  useRegisterAbTests([test]);
  return host?.enabled ? test.value : 'A';
}

// The clock of the chip: drawn again at the next step boundary of the variant (msUntilNextChange), never per second for a stepped variant. The time is read at
// each draw, so a draw for another reason (the menu opens) is never stale. `read` forces a draw (focus, pointer): the accessible name then holds the exact time.
function useKeyClock(variant: KeyTimeVariant, expiresAt: number, active: boolean): { now: number; read: () => void } {
  const [tick, setTick] = useState(0);
  const read = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    if (!active) {
      return undefined;
    }
    const delay = msUntilNextChange(variant, expiresAt - Date.now());
    if (delay === null) {
      return undefined;
    }
    const id = setTimeout(read, delay);
    return () => clearTimeout(id);
  }, [active, variant, expiresAt, tick, read]);
  return { now: Date.now(), read };
}

function KeyChip({ expiresAt, keep, drawn }: { expiresAt: number; keep: KeepChoice; drawn: boolean }) {
  const variant = useKeyChipTime();
  const { now, read } = useKeyClock(variant, expiresAt, drawn);
  if (!drawn) {
    return null;
  }
  return (
    <HeaderActions>
      {/* Pushed to the end of the row of the shell, never squeezed by a long page subtitle. */}
      <div data-testid="unlocked-key-chip" title={PILL_TIP} className="ml-auto shrink-0">
        <KeyChipMenu keep={keep} expiresAt={expiresAt} trigger={<KeyChipTrigger expiresAt={expiresAt} now={now} variant={variant} onRead={read} />} />
      </div>
    </HeaderActions>
  );
}
