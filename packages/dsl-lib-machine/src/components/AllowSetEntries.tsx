import React from 'react';
import { Badge, type BadgeVariant, Card, Checkbox, HorizontalStack, InfoTip, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { LabelledStack } from './forks/LabelledStack.js';
import { TextRun } from './forks/TextRun.js';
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
                <LabelledStack direction="row" wrap align="center" gapX="2" gapY="1">
                  {canAllow && (
                    // The icon Checkbox is a 20 px box with no text baseline: centred on the line of the text next to it.
                    <LabelledStack inlineCentered direction="block">
                      <Checkbox aria-label={`Select entry ${e.index}`} checked={ticked.has(e.index)} disabled={frozen || !e.pickable} onChange={(ev) => onToggle(e.index, ev.target.checked)} />
                    </LabelledStack>
                  )}
              <Text size="xs" tone="muted" text={`${e.index}.`} />
              <Text mono size="xs" text={e.shell} />
                  <LabelledStack direction="block" growBasis>
                    <TextRun wrap="all">
                      <PatternText size="sm" text={e.text} />
                    </TextRun>
                  </LabelledStack>
                  <HorizontalStack wrap align="items-center" gap="gap-1.5">
                {e.kind === 'typed' && <Badge label="Typed" variant="default" tone="subtle" />}
                {/* What the caller asked is flagged by this badge; the sentence that says it was not the owner's decision is its tooltip, not a line of its own. */}
                <Badge label={`Hint: ${e.hintText}`} variant={e.flag !== undefined ? 'warning' : 'default'} tone="subtle" {...(e.flag !== undefined ? { title: `Asked by the caller, not decided by you: ${e.flag}` } : {})} />
                {e.stdin !== undefined && <StdinBadge decl={e.stdin} />}
                {badge !== undefined && <Badge label={badge.label} variant={badge.variant} tone="subtle" />}
                {e.why !== undefined && <InfoTip label={`Why entry ${e.index}`} text={e.why} />}
                  </HorizontalStack>
                </LabelledStack>
            {e.note !== undefined && <Text size="xs" tone="muted" text={e.note} />}
              </VerticalStack>
            </Card>
          </VerticalStack>
        );
      })}
    </VerticalStack>
  );
}
