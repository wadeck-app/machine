import React from 'react';
import { ButtonAction, CompactSelect, HorizontalStack, Notice, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { setAllowWhat } from '../lib/allowSetText.js';
import type { LifetimeChoice } from '../lib/lifetimeChoice.js';
import { CompactLifetime } from './CompactLifetime.js';
import { CustomLifetimeFields } from './CustomLifetimeFields.js';
import { LabelledStack } from './forks/LabelledStack.js';

const MODE_OPTIONS = [
  { value: 'hints', label: "Caller's hints" },
  { value: 'chosen', label: 'Same for all' },
];

export interface AllowSetAnswerProps {
  setName: string;
  canAllow: boolean;
  pickedCount: number;
  /** The definitions that will be signed (ticked alone, or used by a ticked entry): with no entry ticked, they are what Allow signs. */
  aliasCount?: number;
  /** The numbers of the entries that are not ticked. */
  toDecline: number[];
  /** Safer mode, key unlocked, a flagged lifetime: the second click is asked. */
  confirming: boolean;
  /** An answer is under way: the controls are off. */
  frozen: boolean;
  mode: 'hints' | 'chosen';
  onMode: (mode: 'hints' | 'chosen') => void;
  choice: LifetimeChoice;
  onChoice: (choice: LifetimeChoice) => void;
  flags: string[];
  /** What is wrong before anything was read or signed (nothing ticked, a lifetime that is not valid). */
  problem: string | null;
  onAllow: (confirmed: boolean) => void;
  onCancelConfirm: () => void;
  onDeny: () => void;
}

/** The answer of the owner to a set: the lifetime, Allow (or its second click in safer mode) and Deny set, with what is not ticked and what is flagged. */
/** The ONE sentence about what is left unticked: "Entry 3 is not ticked: it will be declined." / "Entries 3 and 4 are ...". */
function declineSentence(numbers: readonly number[]): string {
  if (numbers.length === 1) return `Entry ${numbers[0]} is not ticked: it will be declined.`;
  const list = `${numbers.slice(0, -1).join(', ')} and ${numbers[numbers.length - 1]}`;
  return `Entries ${list} are not ticked: they will be declined.`;
}

export function AllowSetAnswer({ setName, canAllow, pickedCount, aliasCount = 0, toDecline, confirming, frozen, mode, onMode, choice, onChoice, flags, problem, onAllow, onCancelConfirm, onDeny }: AllowSetAnswerProps) {
  return (
    <VerticalStack gap="gap-1.5">
      {canAllow && toDecline.length > 0 && (pickedCount > 0 || aliasCount > 0) && (
        <Text size="xs" tone="muted" text={declineSentence(toDecline)} />
      )}
      <HorizontalStack wrap align="items-center" gap="gap-2" role="group" ariaLabel={`Answer set ${setName}`}>
        {confirming ? (
          <>
            <ButtonAction label="Confirm allow" variant="primary" size="sm" onClick={() => onAllow(true)} />
            <ButtonAction label="Cancel" variant="secondary" size="sm" onClick={onCancelConfirm} />
          </>
        ) : (
          <>
            {canAllow && (
              <>
                <CompactSelect size="sm" ariaLabel="Lifetime of the entries" tooltip="Where the lifetime of each entry comes from" value={mode} options={MODE_OPTIONS} disabled={frozen} onChange={(v) => onMode(v as 'hints' | 'chosen')} />
                {mode === 'chosen' && <CompactLifetime choice={choice} onChange={onChoice} disabled={frozen} />}
                <ButtonAction label={pickedCount > 0 ? `Allow ${pickedCount}` : aliasCount > 0 ? `Allow ${setAllowWhat(0, aliasCount)}` : 'Allow'} variant="primary" size="sm" disabled={frozen || (pickedCount === 0 && aliasCount === 0)} onClick={() => onAllow(false)} />
              </>
            )}
            <ButtonAction label="Deny set" variant="danger-outline" size="sm" disabled={frozen} onClick={onDeny} />
          </>
        )}
      </HorizontalStack>
      {canAllow && mode === 'chosen' && <CustomLifetimeFields choice={choice} onChange={onChoice} disabled={frozen} problem={null} />}
      {confirming && (
        <LabelledStack direction="block" testId="flagged-line">
          <Text size="xs" tone="muted" text={`Flagged: ${flags.join('; ')}. A flagged lifetime needs a second click: Confirm allow signs it, Cancel signs nothing.`} />
        </LabelledStack>
      )}
      {problem !== null && <Notice variant="danger" label={problem} />}
    </VerticalStack>
  );
}
