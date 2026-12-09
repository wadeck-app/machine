import React, { useState } from 'react';
import { ContextMenu, Icon } from '@wadeck-app/dsl-ui';
import type { ContextMenuItem } from '@wadeck-app/dsl-ui';
import { InvisibleIcon } from './forks/InvisibleIcon.js';
import { LabelledStack } from './forks/LabelledStack.js';
import { adminKeyHolder, formatClock, KEEP_CHOICES, type KeepChoice } from '../lib/adminKeyHolder.js';

// The menu of the admin key chip (variant A "quick menu" of the former A/B test "keychip", chosen 2026-12-06). One click applies and closes; Escape closes and
// the focus returns to the trigger; a polite live region says what was applied. The trigger is the filled chip (KeyChipTriggers.tsx).
//
// "Lock now" is the ONLY immediate lock. A duration applies to the held key from now. The menu does NOT offer "Ask every time" (removed on request 2026-12-06):
// that choice stays in the "Keep unlocked for" select of the Allow dialog and the confirm modal.

const EXTEND_MS = 5 * 60_000;
// The durations of the menu: every keep choice that keeps the key for a time.
const MENU_CHOICES = KEEP_CHOICES.filter((c) => c.ms !== null);

const labelOf = (choice: KeepChoice): string => KEEP_CHOICES.find((c) => c.value === choice)?.label ?? choice;

export interface KeyChipMenuProps {
  keep: KeepChoice;
  /** Epoch ms when the held key locks if nothing is signed. */
  expiresAt: number;
  /** The control that opens the menu: ONE focusable button (the menu gives it aria-expanded and gets the focus back on close). */
  trigger: React.ReactNode;
}

export function KeyChipMenu({ keep, expiresAt, trigger }: KeyChipMenuProps) {
  // The sentence a screen reader hears after an action (the visible chip changes by itself).
  const [message, setMessage] = useState('');
  const choose = (choice: KeepChoice) => {
    adminKeyHolder.setKeep(choice);
    setMessage(`Locks ${labelOf(choice)} after your last signature.`);
  };
  const extend = () => {
    adminKeyHolder.extend(EXTEND_MS);
    setMessage(`Extended by ${labelOf('5')}: locks at ${formatClock(adminKeyHolder.snapshot().expiresAt ?? Date.now())} unless you sign.`);
  };
  const mark = (on: boolean) => (on ? <Icon name="check" size="md" /> : <InvisibleIcon name="check" size="md" />);
  const noop = () => undefined;
  const items: ContextMenuItem[] = [
    // The standard menu has no header row: a disabled item says until when, another names the group of durations.
    { label: `Unlocked until ${formatClock(expiresAt)}`, onClick: noop, disabled: true },
    { label: 'Extend by 5 min', icon: <InvisibleIcon name="check" size="md" />, onClick: extend },
    { separator: true, label: '', onClick: noop },
    { label: 'Keep unlocked for', onClick: noop, disabled: true },
    ...MENU_CHOICES.map((c) => ({ label: c.label, icon: mark(c.value === keep), onClick: () => choose(c.value) })),
    { separator: true, label: '', onClick: noop },
    { label: 'Lock now', icon: <Icon name="lock" size="md" />, danger: true, onClick: () => adminKeyHolder.lock() },
  ];
  return (
    <>
      <ContextMenu side="bottom" align="end" items={items} trigger={trigger} />
      <LabelledStack as="span" direction="block" role="status" live srOnly>
        {message}
      </LabelledStack>
    </>
  );
}
