import React from 'react';
import { formatKeyTime, isWarning, KEY_TIME_CHARS, spokenCountdown } from '../lib/keyChipTime.js';
import { KeyChipFace } from './forks/KeyChipFace.js';

// The TRIGGER that opens the menu of the admin key chip (KeyChipMenu.tsx): the filled chip "Unlocked ~5 min" with a chevron, chosen 2026-12-06 after an A/B
// test of eight triggers and one of five times. ONE focusable standard dsl-ui control named "Admin key menu" (the menu puts aria-expanded on it, and "Lock now"
// lives in the menu). Hover and keyboard focus come from the ChipButton; what is drawn inside it is forks/KeyChipFace.

export const TRIGGER_LABEL = 'Admin key menu';

export interface KeyChipTriggerProps {
  /** Epoch ms when the held key locks if nothing is signed. */
  expiresAt: number;
  /** The clock of the page (the chip owns the timer: one tick per step of 5 minutes, not per second). */
  now: number;
  /** Called when the control is focused or pointed at: the chip reads the clock again so the accessible name holds the exact time at that moment. */
  onRead: () => void;
}

const noop = () => undefined;

export function KeyChipTrigger({ expiresAt, now, onRead }: KeyChipTriggerProps) {
  const ms = expiresAt - now;
  return <KeyChipFace warning={isWarning(ms)} label={`${TRIGGER_LABEL}, locks in ${spokenCountdown(ms)}`} time={formatKeyTime(ms)} timeChars={KEY_TIME_CHARS} onClick={noop} onRead={onRead} />;
}
