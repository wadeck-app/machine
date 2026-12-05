import React, { useState } from 'react';
import { Badge, ButtonAction, ChipButton, Collapsible, CompactSelect, ContextMenu, HorizontalStack, IconButton, Notice, Popover, Progress, Slider, Switch, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import type { ContextMenuItem } from '@wadeck-app/dsl-ui';
import { Check, ChevronDown, Lock } from 'lucide-react';
import { adminKeyHolder, formatClock, formatCountdown, KEEP_CHOICES, type KeepChoice } from '../lib/adminKeyHolder.js';

// The five proposals of the popup of the admin key chip (A/B test "keychip", dev dock of the host). The trigger is the same in all of them (badge, chevron
// button, Lock icon); only the popup differs. A choice applies at once (no Save, no Cancel), Escape closes and the focus returns to the trigger, and a polite
// live region says what was applied.

export type KeyChipVariant = 'A' | 'B' | 'C' | 'D' | 'E';

const TITLE = 'Keep the key unlocked';
const EXTEND_MS = 5 * 60_000;
// The choices that keep the key: every choice but "ask every time".
const DURATIONS = KEEP_CHOICES.filter((c) => c.ms !== null);
const labelOf = (choice: KeepChoice): string => KEEP_CHOICES.find((c) => c.value === choice)?.label ?? choice;
const msOf = (choice: KeepChoice): number | null => KEEP_CHOICES.find((c) => c.value === choice)?.ms ?? null;
// Where a choice is made, "ask every time" says before the click that it locks the key now.
const ASK_LABEL = 'Ask every time (locks now)';
const SHORT_LABEL: Record<KeepChoice, string> = { '1': '1m', '5': '5m', '15': '15m', '30': '30m', '60': '1h', ask: 'Every time' };
const SELECT_OPTIONS = KEEP_CHOICES.map((c) => ({ value: c.value, label: c.value === 'ask' ? ASK_LABEL : c.label }));

export interface KeyChipProps {
  keep: KeepChoice;
  /** Epoch ms when the held key locks if nothing is signed. */
  expiresAt: number;
  /** The clock of the page, one tick per second. */
  now: number;
  badgeVariant: 'success' | 'warning';
}

// What the popups do to the holder, and the sentence a screen reader hears afterwards (the visible line of each popup changes by itself).
function useKeyActions() {
  const [message, setMessage] = useState('');
  return {
    message,
    choose(choice: KeepChoice) {
      adminKeyHolder.setKeep(choice);
      setMessage(choice === 'ask' ? 'Key locked: the passphrase is asked for every signature.' : `Locks ${labelOf(choice)} after your last signature.`);
    },
    extend() {
      adminKeyHolder.extend(EXTEND_MS);
      setMessage(`Extended by ${labelOf('5')}: locks at ${formatClock(adminKeyHolder.snapshot().expiresAt ?? Date.now())} unless you sign.`);
    },
    lockNow() {
      adminKeyHolder.lock();
    },
  };
}

type Actions = ReturnType<typeof useKeyActions>;

function Announcer({ message }: { message: string }) {
  return (
    <span role="status" aria-live="polite" className="sr-only">
      {message}
    </span>
  );
}

function CountdownBadge({ expiresAt, now, badgeVariant }: KeyChipProps) {
  return (
    <span role="status" aria-live="off">
      <Badge label={`Key unlocked ${formatCountdown(expiresAt - now)}`} variant={badgeVariant} tone="subtle" size="sm" />
    </span>
  );
}

function LockButton({ actions }: { actions: Actions }) {
  return <IconButton icon={<Lock className="h-3 w-3" aria-hidden="true" />} aria-label="Lock" size="icon-xs" onClick={actions.lockNow} />;
}

const ChevronTrigger = () => <IconButton icon={<ChevronDown className="h-3 w-3" aria-hidden="true" />} aria-label="Change how long the key stays unlocked" size="icon-xs" />;

// The frame of the popup variants: the badge, the chevron that opens the popover, the Lock icon, the live region.
function PopoverFrame({ props, actions, children }: { props: KeyChipProps; actions: Actions; children: React.ReactNode }) {
  return (
    <HorizontalStack gap="gap-1" align="items-center">
      <CountdownBadge {...props} />
      <Popover side="bottom" align="end" className="w-72" ariaLabel={TITLE} trigger={<ChevronTrigger />}>
        {children}
      </Popover>
      <LockButton actions={actions} />
      <Announcer message={actions.message} />
    </HorizontalStack>
  );
}

const lockClock = (props: KeyChipProps) => formatClock(props.expiresAt);
const sentenceOf = (keep: KeepChoice) => (msOf(keep) === null ? 'The key is locked: the passphrase is asked for every signature.' : `Locks ${labelOf(keep)} after your last signature.`);

// A "Quick menu": a menu list (Slack do-not-disturb, macOS menu). One click applies and closes.
export function KeyChipA(props: KeyChipProps) {
  const actions = useKeyActions();
  const mark = (on: boolean) => <Check className={on ? 'h-4 w-4' : 'h-4 w-4 invisible'} aria-hidden="true" />;
  const items: ContextMenuItem[] = [
    // The standard menu has no header row: a disabled item says until when.
    { label: `Unlocked until ${lockClock(props)}`, onClick: () => undefined, disabled: true },
    { label: 'Extend by 5 min', icon: <span className="h-4 w-4" />, onClick: actions.extend },
    { separator: true, label: '', onClick: () => undefined },
    ...KEEP_CHOICES.map((c) => ({ label: c.value === 'ask' ? ASK_LABEL : c.label, icon: mark(c.value === props.keep), onClick: () => actions.choose(c.value) })),
    { separator: true, label: '', onClick: () => undefined },
    { label: 'Lock now', icon: <Lock className="h-4 w-4" aria-hidden="true" />, danger: true, onClick: actions.lockNow },
  ];
  return (
    <HorizontalStack gap="gap-1" align="items-center">
      <CountdownBadge {...props} />
      <ContextMenu side="bottom" align="end" items={items} trigger={<ChevronTrigger />} />
      <LockButton actions={actions} />
      <Announcer message={actions.message} />
    </HorizontalStack>
  );
}

// B "Segmented + countdown": the time left, one chip per duration (the standard toggle chip stands for a segmented control), one muted line, Lock now.
export function KeyChipB(props: KeyChipProps) {
  const actions = useKeyActions();
  const left = props.expiresAt - props.now;
  return (
    <PopoverFrame props={props} actions={actions}>
      <VerticalStack gap="gap-3">
        <Progress label="Time left" value={Math.max(0, left)} max={Math.max(msOf(props.keep) ?? 0, left, 1)} valueLabel={formatCountdown(left)} showValue size="sm" variant="success" />
        <HorizontalStack gap="gap-1" wrap>
          {KEEP_CHOICES.map((c) => (
            <ChipButton
              key={c.value}
              active={c.value === props.keep}
              emphasis="strong"
              aria-pressed={c.value === props.keep}
              aria-label={c.value === 'ask' ? ASK_LABEL : c.label}
              title={c.value === 'ask' ? 'Locks the key now; the passphrase is asked for every signature' : `Locks ${c.label} after your last signature`}
              onClick={() => actions.choose(c.value)}
            >
              {SHORT_LABEL[c.value]}
            </ChipButton>
          ))}
        </HorizontalStack>
        <Text tone="muted" size="sm" text={`Locks at ${lockClock(props)} unless you sign. Every time locks now.`} />
        <ButtonAction label="Lock now" variant="danger-outline" size="sm" onClick={actions.lockNow} />
      </VerticalStack>
    </PopoverFrame>
  );
}

// C "One select": the smallest popup, a select applied on change (macOS "Require password after").
export function KeyChipC(props: KeyChipProps) {
  const actions = useKeyActions();
  return (
    <PopoverFrame props={props} actions={actions}>
      <VerticalStack gap="gap-2">
        <Text text="Auto-lock after" size="sm" />
        <CompactSelect ariaLabel="Auto-lock after" size="sm" value={props.keep} onChange={(v) => actions.choose(v as KeepChoice)} options={SELECT_OPTIONS} />
        <Text tone="muted" size="sm" text={sentenceOf(props.keep)} />
        <ButtonAction label="Lock now" variant="link" size="sm" onClick={actions.lockNow} />
      </VerticalStack>
    </PopoverFrame>
  );
}

// D "Sudo mode card": the state, Extend and Lock now, the setting folded away.
export function KeyChipD(props: KeyChipProps) {
  const actions = useKeyActions();
  return (
    <PopoverFrame props={props} actions={actions}>
      <VerticalStack gap="gap-3">
        <Notice variant="success" label={`Unlocked until ${lockClock(props)}`} />
        <HorizontalStack gap="gap-2" align="items-center">
          <ButtonAction label="Extend by 5 min" variant="primary" size="sm" onClick={actions.extend} />
          <ButtonAction label="Lock now" variant="danger-outline" size="sm" onClick={actions.lockNow} />
        </HorizontalStack>
        <Collapsible title="Auto-lock settings">
          <VerticalStack gap="gap-2">
            <CompactSelect ariaLabel="Auto-lock after" size="sm" value={props.keep} onChange={(v) => actions.choose(v as KeepChoice)} options={SELECT_OPTIONS} />
            <Text tone="muted" size="sm" text={sentenceOf(props.keep)} />
          </VerticalStack>
        </Collapsible>
      </VerticalStack>
    </PopoverFrame>
  );
}

// E "Switch + steps": keep the key between signatures or not, then a stepped slider of durations (Apple Screen Time).
export function KeyChipE(props: KeyChipProps) {
  const actions = useKeyActions();
  const index = Math.max(0, DURATIONS.findIndex((c) => c.value === props.keep));
  return (
    <PopoverFrame props={props} actions={actions}>
      <VerticalStack gap="gap-3">
        <Switch size="sm" label="Keep the key unlocked between signatures" checked={props.keep !== 'ask'} onChange={(on) => actions.choose(on ? '5' : 'ask')} />
        <Text tone="muted" size="sm" text="Turning it off locks the key now and asks the passphrase for every signature." />
        {/* The standard slider shows its raw step number, not a label: the live value is the sentence under it. */}
        <Slider label="Auto-lock after" min={0} max={DURATIONS.length - 1} step={1} value={index} onChange={(i) => actions.choose(DURATIONS[i]!.value)} />
        <Text tone="muted" size="sm" text={sentenceOf(props.keep)} />
        <ButtonAction label="Lock now" variant="danger-outline" size="sm" onClick={actions.lockNow} />
      </VerticalStack>
    </PopoverFrame>
  );
}
