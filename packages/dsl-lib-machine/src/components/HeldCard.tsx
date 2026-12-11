import React from 'react';
import { Badge, Card, Checkbox, Text, VerticalStack, HorizontalStack } from '@wadeck-app/dsl-ui';
import type { AllowApi, AllowResult } from '../lib/allowFlow.js';
import { agoText } from '../lib/agoText.js';
import { entryTextOf, type AllowScope } from '../lib/genericAllow.js';
import { choiceWords, HELD_URGENT_SECONDS, heldLeftText } from '../lib/heldCardText.js';
import type { LifetimeChoice } from '../lib/lifetimeChoice.js';
import { cardFlags } from '../lib/quickAllow.js';
import { DenyForm } from './DenyForm.js';
import { LabelledStack } from './forks/LabelledStack.js';
import { GenericScope } from './GenericScope.js';
import { HeldAnswer } from './HeldAnswer.js';
import { HeldDetails } from './HeldDetails.js';
import type { HeldRequestRow } from './HeldRequests.js';
import { HeldStatusRow } from './HeldStatusRow.js';
import { MachineName } from './MachineName.js';
import { PatternText } from './PatternText.js';

export interface HeldCardProps {
  row: HeldRequestRow;
  /** Seconds left now (the count of the fetch minus the time since). */
  left: number;
  /** Seconds since the list arrived: "asked X ago" ticks from it. */
  elapsed: number;
  api: AllowApi;
  inline: boolean;
  saferMode: boolean;
  /** Whether Allow is offered for the machine of this row. */
  canAllow: boolean;
  /** The machine Allow signs for (absent when Allow is not offered for this row). */
  target: { uuid: string; name: string } | undefined;
  /** The machine of the row, resolved when the answer is drawn (for the Allow and the Deny of this card). */
  machineOf: (row: HeldRequestRow) => { uuid: string; name: string };
  /** Whether the machine that holds the request is reachable directly now (a badge). */
  reach: { state: string; text: string } | undefined;
  ticked: boolean;
  onTick: (on: boolean) => void;
  detailsOpen: boolean;
  onToggleDetails: () => void;
  /** Id of the Details panel the toggle controls. */
  panelId: string;
  scope: AllowScope;
  onScope: (scope: AllowScope) => void;
  choice: LifetimeChoice;
  onChoice: (choice: LifetimeChoice) => void;
  denying: boolean;
  onDeny: () => void;
  onCancelDeny: () => void;
  onDenied: (reason: string | undefined) => void;
  onEvent: React.ComponentProps<typeof HeldAnswer>['onEvent'];
  onDone: (answer: AllowResult) => void;
  onOpenDialog: () => void;
}

/** The row as the Allow signs it: the command is the entry text (the template, or the command asked). */
const signedRowOf = (r: HeldRequestRow, scope: AllowScope): HeldRequestRow & { typed?: boolean } => {
  const command = entryTextOf(r, scope);
  return { ...r, command, ...(command !== r.command ? { typed: true } : {}) };
};

/** One held request that waits for the owner: who asked whom, the countdown, the command in large type, the Details, and the Allow or Deny answer. */
export function HeldCard(p: HeldCardProps) {
  const { row: r, left, canAllow } = p;
  const to = r.machine?.name ?? r.targetName;
  return (
    <VerticalStack as="li" gap="gap-0" ariaLabel={`Held request ${r.command}`} {...(r.note !== undefined ? { 'data-testid': 'notice-row' } : {})}>
      <Card padding="sm">
        <VerticalStack gap="gap-1.5">
          <HorizontalStack wrap align="items-baseline" justify="justify-between" gap="gap-0" gapX="gap-2" data-testid="held-header">
            <HorizontalStack wrap align="items-baseline" gap="gap-0" gapX="gap-2">
              {p.inline && canAllow && left > 0 && (
                // The icon Checkbox (dsl-ui 458) is a 20 px box with no text baseline: centred on the line of the text next to it, not aligned on a baseline.
                <LabelledStack inlineCentered direction="block">
                  <Checkbox aria-label={`Select ${r.command}`} checked={p.ticked} onChange={(e) => p.onTick(e.target.checked)} />
                </LabelledStack>
              )}
              <Text size="sm" tone="muted" text="From ">
                <MachineName name={r.peerText} />
                {/* Who asks whom: the machine that holds the request is the target, this machine for its own rows. */}
                {to !== undefined && (
                  <>
                    <Text size="sm" tone="muted" text=" to " />
                    <MachineName name={to} />
                  </>
                )}
                <Text size="sm" tone="muted" text=" in " />
                <Text mono text={r.shell} />
                {r.note === undefined && <Text size="sm" tone="muted" text={`, asked ${r.askedSecondsAgo === undefined ? r.askedText : agoText(r.askedSecondsAgo + p.elapsed)}`} />}
              </Text>
              {p.reach !== undefined && (
                <LabelledStack as="div" direction="block" testId="reachable-badge">
                  <Badge label={`Reachability: ${p.reach.text}`} variant={p.reach.state === 'direct' ? 'success' : p.reach.state === 'not-direct' ? 'warning' : 'default'} tone="subtle" />
                </LabelledStack>
              )}
            </HorizontalStack>
            <Badge label={heldLeftText(left)} variant={left <= HELD_URGENT_SECONDS ? 'danger' : 'warning'} tone="subtle" />
          </HorizontalStack>
          {/* The command is untrusted text (a notice comes from another machine): a text node only, never interpreted. */}
          <Text mono size="lg" weight="bold" wrap="anywhere" text="">
            <PatternText text={r.command} mono={false} />
          </Text>
          <HeldStatusRow row={r} choiceFlags={canAllow ? cardFlags(p.choice, undefined) : []} open={p.detailsOpen} panelId={p.panelId} onToggle={p.onToggleDetails} />
          <VerticalStack gap="gap-0" id={p.panelId}>
            {p.detailsOpen && <HeldDetails row={r} machine={p.target} words={choiceWords(p.choice)} />}
          </VerticalStack>
          {left > 0 && !p.denying && canAllow && <GenericScope row={r} scope={p.scope} onChange={p.onScope} />}
          {left > 0 && !p.denying && (
            <HeldAnswer
              key={r.id}
              row={signedRowOf(r, p.scope)}
              machine={p.machineOf(r)}
              canAllow={canAllow}
              inline={p.inline}
              saferMode={p.saferMode}
              api={p.api}
              choice={p.choice}
              onChoice={p.onChoice}
              onEvent={p.onEvent}
              onDone={p.onDone}
              onOpenDialog={p.onOpenDialog}
              onDeny={p.onDeny}
            />
          )}
          {left > 0 && p.denying && <DenyForm id={r.id} {...(r.machine !== undefined ? { machine: r.machine.uuid } : {})} api={p.api} onCancel={p.onCancelDeny} onDenied={p.onDenied} />}
        </VerticalStack>
      </Card>
    </VerticalStack>
  );
}
