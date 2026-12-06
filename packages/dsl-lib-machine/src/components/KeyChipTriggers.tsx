import React, { useRef } from 'react';
import { ChipButton } from '@wadeck-app/dsl-ui';
import { ChevronDown, TriangleAlert, Unlock } from 'lucide-react';
import { MONO_STYLE } from '../lib/styleTokens.js';
import { keyTimeOf, minChars, spokenCountdown, type KeyTimeVariant } from '../lib/keyChipTime.js';

// The TRIGGER that opens the menu of the admin key chip (KeyChipMenu.tsx): the filled chip "Unlocked 4:32" with a chevron, chosen 2026-12-06 after an A/B
// test of eight triggers. ONE focusable standard dsl-ui control named "Admin key menu" (the menu puts aria-expanded on it, and "Lock now" lives in the menu).
// Hover and keyboard focus come from the ChipButton. What is still an A/B test is how the time is drawn (KeyChipTime.tsx of the lib, test "keychip-time").

export const TRIGGER_LABEL = 'Admin key menu';

export interface KeyChipTriggerProps {
  /** Epoch ms when the held key locks if nothing is signed. */
  expiresAt: number;
  /** The clock of the page (the chip owns the timer: one tick per step of the variant, not per second). */
  now: number;
  /** How the time is drawn. */
  variant: KeyTimeVariant;
  /** Called when the control is focused or pointed at: the chip reads the clock again so the accessible name holds the exact time at that moment. */
  onRead: () => void;
}

const noop = () => undefined;

// What a variant reserved for its time: the box only grows (a longer text in the same key), and starts over for a new expiry or another variant.
interface Box {
  expiresAt: number;
  variant: KeyTimeVariant;
  chars: number;
  /** The time left when this expiry was first drawn: the full length of the bar of variant E. */
  total: number;
}

function DrainBar({ fraction }: { fraction: number }) {
  return (
    <span data-testid="key-time-bar" aria-hidden="true" className="relative block h-1 w-full">
      <span className="absolute inset-0 rounded-full bg-current opacity-30" />
      <span className="absolute inset-y-0 left-0 rounded-full bg-current transition-[width] duration-500" style={{ width: `${Math.round(fraction * 100)}%` }} />
    </span>
  );
}

export function KeyChipTrigger({ expiresAt, now, variant, onRead }: KeyChipTriggerProps) {
  const ms = expiresAt - now;
  const view = keyTimeOf(variant, ms);
  const box = useRef<Box>({ expiresAt, variant, chars: 0, total: Math.max(ms, 1) });
  if (box.current.expiresAt !== expiresAt || box.current.variant !== variant) {
    box.current = { expiresAt, variant, chars: 0, total: Math.max(ms, 1) };
  }
  box.current.chars = Math.max(box.current.chars, minChars(variant), view.text?.length ?? 0);
  // The monospace token of the module (styleTokens; Text mono would draw text-content, unreadable on the filled chip) and tabular figures, with a width reserved in characters: the chip does not change width from one update to the next.
  // D: the warning colour on the filled chip would be orange on orange, so "<1 min" sits on a surface-coloured pill (its 0.5rem of padding is part of the reserved width).
  const pill = variant === 'D' ? ' rounded-sm px-1' : '';
  const warnText = variant === 'D' && view.warning ? ' bg-surface text-warning' : '';
  const minWidth = variant === 'D' ? `calc(${box.current.chars}ch + 0.5rem)` : `${box.current.chars}ch`;
  return (
    <span data-key-state={view.warning ? 'warning' : 'ok'} className="inline-flex items-center" onFocus={onRead} onPointerEnter={onRead}>
      <ChipButton
        active
        emphasis="strong"
        aria-label={`${TRIGGER_LABEL}, locks in ${spokenCountdown(ms)}`}
        onClick={noop}
        className="inline-flex items-center gap-1.5 focus-visible:ring-2"
      >
        {view.warning ? <TriangleAlert className="h-3.5 w-3.5" aria-hidden="true" /> : <Unlock className="h-3.5 w-3.5" aria-hidden="true" />}
        <span>
          Unlocked{' '}
          <span data-testid="key-time" className={`inline-block align-middle tabular-nums${pill}${warnText}`} style={{ ...MONO_STYLE, minWidth }}>
            {view.text ?? <DrainBar fraction={Math.min(1, Math.max(0, ms / box.current.total))} />}
          </span>
        </span>
        <ChevronDown className="h-3 w-3" aria-hidden="true" />
      </ChipButton>
    </span>
  );
}
