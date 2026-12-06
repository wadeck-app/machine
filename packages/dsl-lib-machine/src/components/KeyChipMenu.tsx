import React, { useState } from 'react';
import { ContextMenu } from '@wadeck-app/dsl-ui';
import type { ContextMenuItem } from '@wadeck-app/dsl-ui';
import { Check, Lock } from 'lucide-react';
import { adminKeyHolder, formatClock, KEEP_CHOICES, type KeepChoice } from '../lib/adminKeyHolder.js';

// The menu of the admin key chip (variant A "quick menu" of the former A/B test "keychip", chosen 2026-12-06). One click applies and closes; Escape closes and
// the focus returns to the trigger; a polite live region says what was applied. The trigger is the A/B test "keychip-trigger" (KeyChipTriggers.tsx).
//
// "Lock now" is the ONLY immediate lock. A duration applies to the held key from now; "Ask every time" applies from the NEXT unlock (the key held now keeps
// its own expiry), and its label says so before the click.

const EXTEND_MS = 5 * 60_000;
const ASK_LABEL = 'Ask every time (from the next unlock)';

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
    // Read before the change: "Ask every time" leaves the held key and its expiry as they are.
    const heldUntil = adminKeyHolder.snapshot().expiresAt;
    adminKeyHolder.setKeep(choice);
    setMessage(
      choice === 'ask'
        ? `The passphrase is asked for every signature from the next unlock; the key held now stays unlocked until ${formatClock(heldUntil ?? Date.now())}.`
        : `Locks ${labelOf(choice)} after your last signature.`,
    );
  };
  const extend = () => {
    adminKeyHolder.extend(EXTEND_MS);
    setMessage(`Extended by ${labelOf('5')}: locks at ${formatClock(adminKeyHolder.snapshot().expiresAt ?? Date.now())} unless you sign.`);
  };
  const mark = (on: boolean) => <Check className={on ? 'h-4 w-4' : 'h-4 w-4 invisible'} aria-hidden="true" />;
  const noop = () => undefined;
  const items: ContextMenuItem[] = [
    // The standard menu has no header row: a disabled item says until when, another names the group of durations.
    { label: `Unlocked until ${formatClock(expiresAt)}`, onClick: noop, disabled: true },
    { label: 'Extend by 5 min', icon: <span className="h-4 w-4" />, onClick: extend },
    { separator: true, label: '', onClick: noop },
    { label: 'Keep unlocked for', onClick: noop, disabled: true },
    ...KEEP_CHOICES.map((c) => ({ label: c.value === 'ask' ? ASK_LABEL : c.label, icon: mark(c.value === keep), onClick: () => choose(c.value) })),
    { separator: true, label: '', onClick: noop },
    { label: 'Lock now', icon: <Lock className="h-4 w-4" aria-hidden="true" />, danger: true, onClick: () => adminKeyHolder.lock() },
  ];
  return (
    <>
      <ContextMenu side="bottom" align="end" items={items} trigger={trigger} />
      <span role="status" aria-live="polite" className="sr-only">
        {message}
      </span>
    </>
  );
}
