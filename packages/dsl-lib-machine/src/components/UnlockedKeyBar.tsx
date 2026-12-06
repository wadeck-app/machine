import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ButtonAction, HeaderActions, HorizontalStack, Notice, useAbExperiments, useAbTest, useRegisterAbTests } from '@wadeck-app/dsl-ui';
import { adminKeyHolder, formatCountdown, type KeepChoice } from '../lib/adminKeyHolder.js';
import { KeyChipMenu } from './KeyChipMenu.js';
import { TRIGGER_OF, type KeyChipTriggerVariant } from './KeyChipTriggers.js';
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

const TRIGGER_OPTIONS = {
  '1': { label: '1: badge + chevron', hint: 'The former look without the Lock icon: a green badge with the time, a small chevron button opens the menu.' },
  '2': { label: '2: outlined chip', hint: 'One outlined pill: open padlock, the time, chevron. The whole pill opens the menu.' },
  '3': { label: '3: ghost, time only', hint: 'A quiet ghost button: open padlock and "4:32" only.' },
  '4': { label: '4: secondary button', hint: 'A toolbar-weight bordered button: key icon and "Admin key 4:32".' },
  '5': { label: '5: icon only', hint: 'One open padlock, green (amber under a minute); the time is in the tooltip.' },
  '6': { label: '6: split button', hint: 'A bordered frame: state and time on the left, chevron button on the right.' },
  '7': { label: '7: status dot', hint: 'A dot (green, amber under a minute) and "Unlocked 4:32" as a ghost button.' },
  '8': { label: '8: filled chip', hint: 'The loudest: a primary-filled pill "Unlocked 4:32" with chevron.' },
} as const;

// The menu is chosen (variant A of the former test "keychip"); what is still an A/B test is its TRIGGER, in the dock of the host (dev only, `dev --ab-tests`):
// the host does not run experiments in production, and the trigger is then the reference 1 whatever a browser stored.
function useKeyChipTrigger(): KeyChipTriggerVariant {
  const host = useAbExperiments();
  const test = useAbTest<KeyChipTriggerVariant>({ id: 'keychip-trigger', label: 'Key chip trigger', initial: '1', options: TRIGGER_OPTIONS });
  useRegisterAbTests([test]);
  return host?.enabled ? test.value : '1';
}

function KeyChip({ expiresAt, now, keep, drawn }: { expiresAt: number; now: number; keep: KeepChoice; drawn: boolean }) {
  const variant = useKeyChipTrigger();
  if (!drawn) {
    return null;
  }
  const Trigger = TRIGGER_OF[variant];
  return (
    <HeaderActions>
      {/* Pushed to the end of the row of the shell, never squeezed by a long page subtitle. */}
      <div data-testid="unlocked-key-chip" title={PILL_TIP} className="ml-auto shrink-0">
        <KeyChipMenu keep={keep} expiresAt={expiresAt} trigger={<Trigger expiresAt={expiresAt} now={now} />} />
      </div>
    </HeaderActions>
  );
}
