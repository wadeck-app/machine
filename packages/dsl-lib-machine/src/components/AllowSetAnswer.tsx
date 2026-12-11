import React from 'react';
import { ButtonAction, CompactSelect, HorizontalStack, Notice, Text, VerticalStack } from '@wadeck-app/dsl-ui';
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
  /** What the machine that sent the set is called in the sentence about the entries left unticked. */
  peerText: string;
  canAllow: boolean;
  pickedCount: number;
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
export function AllowSetAnswer({ setName, peerText, canAllow, pickedCount, toDecline, confirming, frozen, mode, onMode, choice, onChoice, flags, problem, onAllow, onCancelConfirm, onDeny }: AllowSetAnswerProps) {
  return (
    <VerticalStack gap="gap-1.5">
      {canAllow && toDecline.length > 0 && pickedCount > 0 && (
        <Text size="xs" tone="muted" text={`Not ticked: ${toDecline.length === 1 ? 'entry' : 'entries'} ${toDecline.join(', ')} will be marked declined once the policy is delivered (${peerText} reads ${toDecline.length === 1 ? 'it' : 'them'} declined).`} />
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
                <ButtonAction label={pickedCount === 0 ? 'Allow' : `Allow ${pickedCount}`} variant="primary" size="sm" disabled={frozen || pickedCount === 0} onClick={() => onAllow(false)} />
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
