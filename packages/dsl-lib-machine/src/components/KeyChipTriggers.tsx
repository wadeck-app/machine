import React from 'react';
import { ChipButton } from '@wadeck-app/dsl-ui';
import { ChevronDown, TriangleAlert, Unlock } from 'lucide-react';
import { formatKeyTime, isWarning, KEY_TIME_CHARS, spokenCountdown } from '../lib/keyChipTime.js';

// The TRIGGER that opens the menu of the admin key chip (KeyChipMenu.tsx): the filled chip "Unlocked ~5 min" with a chevron, chosen 2026-12-06 after an A/B
// test of eight triggers and one of five times. ONE focusable standard dsl-ui control named "Admin key menu" (the menu puts aria-expanded on it, and "Lock now"
// lives in the menu). Hover and keyboard focus come from the ChipButton.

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
  const warning = isWarning(ms);
  // Under a minute the warning colour on the filled chip would be orange on orange: the time sits on a surface-coloured pill. Its padding (px-1) is cancelled by
  // an equal negative margin (-mx-1) in EVERY state, so the footprint is the reserved width alone: the chip never changes size and leaves no gap before the arrow.
  const pill = warning ? ' bg-surface text-warning' : '';
  return (
    <span data-key-state={warning ? 'warning' : 'ok'} className="inline-flex items-center" onFocus={onRead} onPointerEnter={onRead}>
      <ChipButton
        active
        emphasis="strong"
        aria-label={`${TRIGGER_LABEL}, locks in ${spokenCountdown(ms)}`}
        onClick={noop}
        className="inline-flex items-center gap-1.5 focus-visible:ring-2"
      >
        {warning ? <TriangleAlert className="h-3.5 w-3.5" aria-hidden="true" /> : <Unlock className="h-3.5 w-3.5" aria-hidden="true" />}
        {/* ONE row, one baseline: the time has no font, size or line height of its own (it inherits the label's); tabular figures keep the digits at a fixed width. */}
        <span className="inline-flex items-baseline gap-1">
          <span>Unlocked</span>{' '}
          <span data-testid="key-time" className={`inline-block rounded-sm px-1 -mx-1 text-left tabular-nums${pill}`} style={{ minWidth: `${KEY_TIME_CHARS}ch` }}>
            {formatKeyTime(ms)}
          </span>
        </span>
        <ChevronDown className="h-3 w-3" aria-hidden="true" />
      </ChipButton>
    </span>
  );
}
