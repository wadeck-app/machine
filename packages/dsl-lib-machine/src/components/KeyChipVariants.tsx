import React, { useState } from 'react';
import { Badge, ButtonAction, ChipButton, CompactSelect, Dialog, HorizontalStack, IconButton, Popover, RadioGroup, VerticalStack } from '@wadeck-app/dsl-ui';
import { ChevronDown, Lock, SlidersHorizontal } from 'lucide-react';
import { adminKeyHolder, formatClock, formatCountdown, KEEP_CHOICES, type KeepChoice } from '../lib/adminKeyHolder.js';

// The three variants of the admin key chip (A/B test "keychip", dev dock of the host). In each of them the duration is chosen in a small popup and applied on
// Save (a change alone does nothing), Cancel and Escape drop the draft, the Lock icon stays one click.

export type KeyChipVariant = 'A' | 'B' | 'C';

const TITLE = 'Keep the key unlocked';
const OPTIONS = KEEP_CHOICES.map((c) => ({ value: c.value, label: c.label }));
const labelOf = (choice: KeepChoice): string => KEEP_CHOICES.find((c) => c.value === choice)?.label ?? choice;
const msOf = (choice: KeepChoice): number | null => KEEP_CHOICES.find((c) => c.value === choice)?.ms ?? null;
// The Dialog opens on the click of its trigger itself.
const OPENED_BY_THE_DIALOG = () => undefined;
const ASK_LOCKS_NOW = 'Saving locks the key now: the passphrase is asked for every signature.';

export interface KeyChipProps {
  keep: KeepChoice;
  /** Epoch ms when the held key locks if nothing is signed. */
  expiresAt: number;
  /** The clock of the page, one tick per second. */
  now: number;
  badgeVariant: 'success' | 'warning';
}

function CountdownBadge({ expiresAt, now, badgeVariant }: KeyChipProps) {
  return (
    <span role="status" aria-live="off">
      <Badge label={`Key unlocked ${formatCountdown(expiresAt - now)}`} variant={badgeVariant} tone="subtle" size="sm" />
    </span>
  );
}

function LockButton() {
  return <IconButton icon={<Lock className="h-3 w-3" aria-hidden="true" />} aria-label="Lock" size="icon-xs" onClick={() => adminKeyHolder.lock()} />;
}

// The draft of an opened popup: it starts again from the held choice at each opening, and nothing is applied before Save.
function useDraft(keep: KeepChoice) {
  const [open, setOpenState] = useState(false);
  const [draft, setDraft] = useState<KeepChoice>(keep);
  const setOpen = (next: boolean) => {
    if (next) {
      setDraft(keep);
    }
    setOpenState(next);
  };
  return {
    open,
    setOpen,
    draft,
    setDraft,
    changed: draft !== keep,
    save: () => {
      adminKeyHolder.setKeep(draft);
      setOpenState(false);
    },
    cancel: () => setOpenState(false),
  };
}

type Draft = ReturnType<typeof useDraft>;

function Buttons({ d, lockNow }: { d: Draft; lockNow?: boolean }) {
  return (
    <HorizontalStack gap="gap-2" align="items-center">
      {lockNow ? (
        <ButtonAction
          label="Lock now"
          variant="link"
          size="sm"
          onClick={() => {
            d.cancel();
            adminKeyHolder.lock();
          }}
        />
      ) : null}
      <ButtonAction label="Cancel" variant="secondary" size="sm" onClick={d.cancel} />
      <ButtonAction label="Save" variant="primary" size="sm" disabled={!d.changed} disabledReason="Choose another time to save" onClick={d.save} />
    </HorizontalStack>
  );
}

// When the key locks with the draft: the real time while nothing changed, from now once saved.
function lockLine({ draft, keep, expiresAt, now }: { draft: KeepChoice; keep: KeepChoice; expiresAt: number; now: number }): string {
  const ms = msOf(draft);
  if (ms === null) {
    return ASK_LOCKS_NOW;
  }
  return `Locks at ${formatClock(draft === keep ? expiresAt : now + ms)}`;
}

function RadioBody({ d, props }: { d: Draft; props: KeyChipProps }) {
  return (
    <VerticalStack gap="gap-3">
      <RadioGroup label="For how long" options={OPTIONS} value={d.draft} onChange={(v) => d.setDraft(v as KeepChoice)} />
      <span className="text-sm text-muted">{lockLine({ draft: d.draft, keep: props.keep, expiresAt: props.expiresAt, now: props.now })}</span>
    </VerticalStack>
  );
}

// A: the badge, a chevron button that opens a popover (radio choices, the lock time, Cancel and Save), the Lock icon.
export function KeyChipA(props: KeyChipProps) {
  const d = useDraft(props.keep);
  return (
    <HorizontalStack gap="gap-1" align="items-center">
      <CountdownBadge {...props} />
      <Popover
        open={d.open}
        onOpenChange={d.setOpen}
        side="bottom"
        align="end"
        className="w-72"
        ariaLabel={TITLE}
        trigger={<IconButton icon={<ChevronDown className="h-3 w-3" aria-hidden="true" />} aria-label="Change how long the key stays unlocked" size="icon-xs" />}
      >
        <VerticalStack gap="gap-3">
          <h2 className="text-sm font-semibold text-content">{TITLE}</h2>
          <RadioBody d={d} props={props} />
          <Buttons d={d} lockNow />
        </VerticalStack>
      </Popover>
      <LockButton />
    </HorizontalStack>
  );
}

// B: the chip is one button, "Key unlocked 59:55"; it opens a small dialog with Save at the bottom right.
export function KeyChipB(props: KeyChipProps) {
  const d = useDraft(props.keep);
  const text = `Key unlocked ${formatCountdown(props.expiresAt - props.now)}`;
  return (
    <HorizontalStack gap="gap-1" align="items-center">
      <Dialog
        title={TITLE}
        size="sm"
        open={d.open}
        onOpenChange={d.setOpen}
        trigger={
          <ChipButton color={props.badgeVariant === 'warning' ? 'yellow' : 'green'} active onClick={OPENED_BY_THE_DIALOG} title="Change how long the key stays unlocked">
            {text}
          </ChipButton>
        }
        actions={<Buttons d={d} />}
      >
        <VerticalStack gap="gap-3">
          <RadioBody d={d} props={props} />
          <ButtonAction
            label="Lock now"
            variant="link"
            size="sm"
            onClick={() => {
              d.cancel();
              adminKeyHolder.lock();
            }}
          />
        </VerticalStack>
      </Dialog>
      <LockButton />
    </HorizontalStack>
  );
}

// C: the badge, a settings icon that opens a popover with a select and the sentence of the choice, the Lock icon.
export function KeyChipC(props: KeyChipProps) {
  const d = useDraft(props.keep);
  const ms = msOf(d.draft);
  return (
    <HorizontalStack gap="gap-1" align="items-center">
      <CountdownBadge {...props} />
      <Popover
        open={d.open}
        onOpenChange={d.setOpen}
        side="bottom"
        align="end"
        className="w-72"
        ariaLabel={TITLE}
        trigger={<IconButton icon={<SlidersHorizontal className="h-3 w-3" aria-hidden="true" />} aria-label="Key unlocked settings" size="icon-xs" />}
      >
        <VerticalStack gap="gap-3">
          <h2 className="text-sm font-semibold text-content">{TITLE}</h2>
          <CompactSelect ariaLabel="Keep unlocked for" size="sm" value={d.draft} onChange={(v) => d.setDraft(v as KeepChoice)} options={OPTIONS} />
          <span className="text-sm text-muted">{ms === null ? ASK_LOCKS_NOW : `The key locks ${labelOf(d.draft)} after your last signature.`}</span>
          <Buttons d={d} />
        </VerticalStack>
      </Popover>
      <LockButton />
    </HorizontalStack>
  );
}
