import React from 'react';
import { Badge, type BadgeVariant, Card, Checkbox, HorizontalStack, InfoTip, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { LabelledStack } from './forks/LabelledStack.js';
import { PatternText } from './PatternText.js';
import type { AllowSetEntry } from '../lib/allowSetFlow.js';
import { StdinBadge } from './StdinBadge.js';

// The entries of a set, each exactly as it would be signed: the number, the shell, the text (a text node, in monospace, wrapped at any character: a caller wrote it), the lifetime
// hint of the caller and the stdin rule, then what the admin machine found against the policy it last signed. A checkbox per entry that can be signed. Nothing here is a right: the
// card signs the ticked ones in one policy when the owner presses Allow.

const STATUS_BADGE: Partial<Record<AllowSetEntry['status'], { label: string; variant: BadgeVariant }>> = {
  'already-allowed': { label: 'Already allowed', variant: 'success' },
  renew: { label: 'Renew needed', variant: 'warning' },
  different: { label: 'Different shell', variant: 'warning' },
  declined: { label: 'Declined', variant: 'default' },
  refused: { label: 'Cannot be allowed', variant: 'danger' },
};

/** The `hintText` of an entry whose caller gave no lifetime (machine-core `allowSetAdmin`). */
const NO_HINT = 'no hint';

export interface AllowSetEntriesProps {
  entries: readonly AllowSetEntry[];
  ticked: ReadonlySet<number>;
  /** False: nothing can be signed here (no admin key, mode local): the entries are only read, no checkbox. */
  canAllow: boolean;
  /** The signature is running: the boxes are frozen. */
  frozen?: boolean;
  onToggle: (index: number, on: boolean) => void;
}

export function AllowSetEntries({ entries, ticked, canAllow, frozen = false, onToggle }: AllowSetEntriesProps) {
  return (
    <VerticalStack as="ul" gap="gap-1.5" ariaLabel="Entries of the set">
      {entries.map((e) => {
        const badge = STATUS_BADGE[e.status];
        return (
          <VerticalStack as="li" gap="gap-0" ariaLabel={`Entry ${e.index}`} data-testid="set-entry" data-status={e.status} key={e.index}>
            <Card padding="sm">
              <VerticalStack gap="gap-1">
                <HorizontalStack wrap align="items-center" gapX="gap-2" gapY="gap-1">
                  {canAllow && (
                    // The icon Checkbox is a 20 px box with no text baseline: the row (items-center) centres it on the line of the text next to it.
                    <Checkbox aria-label={`Select entry ${e.index}`} checked={ticked.has(e.index)} disabled={frozen || !e.pickable} onChange={(ev) => onToggle(e.index, ev.target.checked)} />
                  )}
              <Text size="xs" tone="muted" text={`${e.index}.`} />
              <Text mono size="xs" text={e.shell} />
                  <LabelledStack direction="block" growBasis>
                    <Text tone="inherit" wrap="anywhere" text="">
                      <PatternText size="sm" text={e.text} />
                    </Text>
                  </LabelledStack>
                  <HorizontalStack wrap align="items-center" gap="gap-1.5">
                {e.kind === 'typed' && <Badge label="Typed" variant="default" tone="subtle" />}
                {/* The set proposes the alias this entry uses: ticking the entry also signs its definition (shown in full above the entries). */}
                {e.proposed !== undefined && e.proposed.length > 0 && <Badge label="Proposed alias" variant="warning" tone="subtle" title={`${e.proposed.map((n) => `<@${n}>`).join(', ')} ${e.proposed.length === 1 ? 'is' : 'are'} defined by this set, not on the machine yet: ticking this entry also signs ${e.proposed.length === 1 ? 'its definition' : 'their definitions'}`} focusable />}
                {/* What the caller asked is flagged by this badge; the sentence that says it was not the owner's decision is its tooltip, not a line of its own. No hint, no badge: "no hint" on every card is noise (the lifetime refusal says it when it matters). */}
                {e.hintText !== NO_HINT && <Badge label={`Hint: ${e.hintText}`} variant={e.flag !== undefined ? 'warning' : 'default'} tone="subtle" {...(e.flag !== undefined ? { title: `Asked by the caller, not decided by you: ${e.flag}` } : {})} />}
                {e.stdin !== undefined && <StdinBadge decl={e.stdin} />}
                {/* The sentence that explains the status is the tooltip of its badge, not a line under the card. */}
                {badge !== undefined && <Badge label={badge.label} variant={badge.variant} tone="subtle" {...(e.note !== undefined ? { title: e.note, focusable: true } : {})} />}
                {e.why !== undefined && <InfoTip label={`Why entry ${e.index}`} text={e.why} />}
                  </HorizontalStack>
                </HorizontalStack>
            {/* A command alias: the alias form is what is signed, the full line is what runs; both are always shown, never cut. */}
            {e.expanded !== undefined && <Text mono size="xs" tone="muted" wrap="anywhere" text={`expands to: ${e.expanded}`} />}
            {badge === undefined && e.note !== undefined && <Text size="xs" tone="muted" text={e.note} />}
              </VerticalStack>
            </Card>
          </VerticalStack>
        );
      })}
    </VerticalStack>
  );
}
