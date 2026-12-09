import React from 'react';
import { ChipButton } from '@wadeck-app/dsl-ui';
import { Glyph } from './Glyph.js';

/**
 * @fork
 * @upstream none
 * @lacks the filled chip of the admin key: a ChipButton with an icon, the word "Unlocked", a time of fixed width and a chevron, on one baseline; ChipButton takes no className, no gap and no icon slot, and a warning time needs its own pill
 * @considered ChipButton, Badge, Text, IconButton
 */

// The face of the TRIGGER that opens the menu of the admin key chip (KeyChipTriggers.tsx): the filled chip "Unlocked ~5 min" with a chevron. ONE focusable standard
// dsl-ui control (the ChipButton, which gives the hover and the keyboard focus); this file only draws what is inside and around it.

export interface KeyChipFaceProps {
  /** Under a minute the warning colour on the filled chip would be orange on orange: the time sits on a surface-coloured pill. */
  warning: boolean;
  /** The accessible name of the control. */
  label: string;
  /** The time as drawn (`formatKeyTime`). */
  time: string;
  /** The width reserved for the time, in characters (ch): the chip never changes size. */
  timeChars: number;
  onClick: () => void;
  /** Called when the control is focused or pointed at. */
  onRead: () => void;
}

export function KeyChipFace({ warning, label, time, timeChars, onClick, onRead }: KeyChipFaceProps) {
  // The right padding (px-1) of the pill is cancelled by -mr-1 in EVERY state: no gap before the arrow. The left padding is NOT cancelled: the pill starts a gap after the
  // word (its colour never touches "Unlocked"). The classes differ by colours only, so the footprint is the same in every state: the chip never changes size.
  const pill = warning ? ' bg-surface text-warning' : '';
  return (
    <span data-key-state={warning ? 'warning' : 'ok'} className="inline-flex items-center" onFocus={onRead} onPointerEnter={onRead}>
      <ChipButton active emphasis="strong" aria-label={label} onClick={onClick} className="inline-flex items-center gap-1.5 focus-visible:ring-2">
        <Glyph name={warning ? 'triangle-alert' : 'unlock'} size="sm" />
        {/* ONE row, one baseline: the time has no font, size or line height of its own (it inherits the label's); tabular figures keep the digits at a fixed width. */}
        <span className="inline-flex items-baseline gap-1">
          <span>Unlocked</span>{' '}
          <span data-testid="key-time" className={`inline-block rounded-sm px-1 -mr-1 text-left tabular-nums${pill}`} style={{ minWidth: `${timeChars}ch` }}>
            {time}
          </span>
        </span>
        <Glyph name="chevron-down" size="xs" />
      </ChipButton>
    </span>
  );
}
