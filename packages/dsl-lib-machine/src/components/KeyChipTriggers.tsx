import React from 'react';
import { Badge, ButtonAction, ChipButton, HorizontalStack, IconButton } from '@wadeck-app/dsl-ui';
import { ChevronDown, KeyRound, TriangleAlert, Unlock } from 'lucide-react';
import { formatClock, formatCountdown } from '../lib/adminKeyHolder.js';

// The eight proposals of the TRIGGER that opens the menu of the admin key chip (A/B test "keychip-trigger", dev dock of the host; the menu itself is chosen,
// KeyChipMenu.tsx). Each is ONE focusable standard dsl-ui control named "Admin key menu" (the menu puts aria-expanded on it) and none has a Lock icon: the
// menu has "Lock now". Every one has a hover and a keyboard focus effect: the buttons bring them, the chips get a theme-token hover background.

export type KeyChipTriggerVariant = '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8';

export const TRIGGER_LABEL = 'Admin key menu';

export interface KeyChipTriggerProps {
  /** Epoch ms when the held key locks if nothing is signed. */
  expiresAt: number;
  /** The clock of the page, one tick per second. */
  now: number;
}

const WARN_BELOW_MS = 60_000;
const isWarning = ({ expiresAt, now }: KeyChipTriggerProps) => expiresAt - now < WARN_BELOW_MS;
const time = (p: KeyChipTriggerProps) => formatCountdown(p.expiresAt - p.now);
const noop = () => undefined;
// The state is carried by the colour of the icon (green, amber under a minute); the attribute is what the tests and the layout check read.
const stateIcon = (p: KeyChipTriggerProps, Icon: typeof Unlock = Unlock) => <Icon className={isWarning(p) ? 'h-3.5 w-3.5 text-warning' : 'h-3.5 w-3.5 text-success'} aria-hidden="true" />;
const Chevron = () => <ChevronDown className="h-3 w-3" aria-hidden="true" />;

function State({ p, children }: { p: KeyChipTriggerProps; children: React.ReactNode }) {
  return <span data-key-state={isWarning(p) ? 'warning' : 'ok'} className="inline-flex items-center">{children}</span>;
}

// 1 Badge and chevron: the former trigger without the Lock icon. The badge says the state, the small chevron button opens the menu.
export function KeyChipTrigger1(p: KeyChipTriggerProps) {
  return (
    <State p={p}>
      <HorizontalStack gap="gap-1" align="items-center">
        <span role="status" aria-live="off">
          <Badge label={`Key unlocked ${time(p)}`} variant={isWarning(p) ? 'warning' : 'success'} tone="subtle" size="sm" />
        </span>
        <IconButton icon={<Chevron />} aria-label={TRIGGER_LABEL} size="icon-xs" />
      </HorizontalStack>
    </State>
  );
}

// 2 Chip: one outlined pill, icon, "Key unlocked 4:32", chevron; the whole pill opens the menu.
export function KeyChipTrigger2(p: KeyChipTriggerProps) {
  return (
    <State p={p}>
      <ChipButton aria-label={TRIGGER_LABEL} onClick={noop} className="inline-flex items-center gap-1.5 hover:bg-muted-bg focus-visible:ring-2">
        {stateIcon(p)}
        <span>Key unlocked {time(p)}</span>
        <Chevron />
      </ChipButton>
    </State>
  );
}

// 3 Ghost button, countdown only: a quiet icon and the time, nothing else.
export function KeyChipTrigger3(p: KeyChipTriggerProps) {
  return (
    <State p={p}>
      <ButtonAction variant="ghost" size="xs" ariaLabel={TRIGGER_LABEL} icon={stateIcon(p)} label={time(p)} />
    </State>
  );
}

// 4 Secondary button with a label: key icon and "Admin key 4:32", the weight of a toolbar button.
export function KeyChipTrigger4(p: KeyChipTriggerProps) {
  return (
    <State p={p}>
      <ButtonAction variant="secondary" size="xs" ariaLabel={TRIGGER_LABEL} icon={<KeyRound className="h-3.5 w-3.5" aria-hidden="true" />} label={`Admin key ${time(p)}`} />
    </State>
  );
}

// 5 Icon only: one green (amber under a minute) open padlock, the time in the tooltip.
export function KeyChipTrigger5(p: KeyChipTriggerProps) {
  return (
    <State p={p}>
      <IconButton icon={stateIcon(p)} aria-label={TRIGGER_LABEL} size="icon-sm" tooltip={`Admin key unlocked until ${formatClock(p.expiresAt)}`} />
    </State>
  );
}

// 6 Split button: the state on the left (not clickable), the chevron button on the right, in one bordered frame.
export function KeyChipTrigger6(p: KeyChipTriggerProps) {
  return (
    <State p={p}>
      <span className="inline-flex items-center rounded border border-border">
        <span className="inline-flex items-center gap-1.5 px-2 text-xs font-medium text-content">
          {stateIcon(p)}
          {time(p)}
        </span>
        <span className="border-l border-border">
          <IconButton icon={<Chevron />} aria-label={TRIGGER_LABEL} size="icon-xs" />
        </span>
      </span>
    </State>
  );
}

// 7 Status dot: a coloured dot and "Unlocked 4:32" as a ghost button, no chevron.
export function KeyChipTrigger7(p: KeyChipTriggerProps) {
  const dot = <span className={isWarning(p) ? 'h-2 w-2 rounded-full bg-warning' : 'h-2 w-2 rounded-full bg-success'} aria-hidden="true" />;
  return (
    <State p={p}>
      <ButtonAction variant="ghost" size="xs" ariaLabel={TRIGGER_LABEL} icon={dot} label={`Unlocked ${time(p)}`} />
    </State>
  );
}

// 8 Filled chip: the primary-filled pill (the loudest), icon swapped for a warning triangle under a minute.
export function KeyChipTrigger8(p: KeyChipTriggerProps) {
  return (
    <State p={p}>
      <ChipButton active emphasis="strong" aria-label={TRIGGER_LABEL} onClick={noop} className="inline-flex items-center gap-1.5 focus-visible:ring-2">
        {isWarning(p) ? <TriangleAlert className="h-3.5 w-3.5" aria-hidden="true" /> : <Unlock className="h-3.5 w-3.5" aria-hidden="true" />}
        <span>Unlocked {time(p)}</span>
        <Chevron />
      </ChipButton>
    </State>
  );
}

export const TRIGGER_OF = {
  '1': KeyChipTrigger1,
  '2': KeyChipTrigger2,
  '3': KeyChipTrigger3,
  '4': KeyChipTrigger4,
  '5': KeyChipTrigger5,
  '6': KeyChipTrigger6,
  '7': KeyChipTrigger7,
  '8': KeyChipTrigger8,
} as const;
