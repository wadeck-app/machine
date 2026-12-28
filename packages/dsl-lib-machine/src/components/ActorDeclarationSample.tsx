import React from 'react';
import { Badge, ButtonAction, Card, Collapsible, HorizontalStack, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { SAMPLE_ACTORS, SHAPE_NOTE } from '../lib/actorDeclarationSample.js';
import { useActorDeclarationVariant } from './actorDeclarationVariant.js';
import { MessageCards, RiskFirst, Signature, TableView, Walkthrough } from './ActorDeclarationVariants.js';

// MACH-329: a clearly marked SAMPLE card on the Requests page, dev server only. It signs nothing: the actor feature does not exist.

const NOTHING_SIGNS = 'Sample only: there is nothing to sign.';

export function ActorDeclarationSample() {
  const variant = useActorDeclarationVariant();
  if (variant === null) {
    return null;
  }
  const actors = SAMPLE_ACTORS;
  const note = (
    <VerticalStack padding="sm" tint="warning">
      <Text block weight="semibold" text={SHAPE_NOTE} />
    </VerticalStack>
  );
  const body = {
    risk: <RiskFirst actors={actors} />,
    table: <TableView actors={actors} />,
    cards: <MessageCards actors={actors} />,
    signature: <Signature actors={actors} />,
    walkthrough: <Walkthrough actors={actors} note={note} />,
  }[variant];
  return (
    <Card padding="sm" border>
      <Collapsible
        defaultOpen
        header={
          <HorizontalStack gap="gap-2" align="items-center" wrap>
            <Badge label="SAMPLE" variant="info" />
            <Text weight="bold" text={`Actor declaration to sign: ${actors.map((a) => a.name).join(', ')}`} />
            <Text size="sm" tone="muted" text="Design preview, nothing is real" />
          </HorizontalStack>
        }
      >
        <VerticalStack gap="gap-4" padding="sm">
          {/* The walkthrough shows the note and signs in its last step. */}
          {variant === 'walkthrough' ? body : (
            <>
              {body}
              {note}
              <HorizontalStack gap="gap-2" justify="justify-end">
                <ButtonAction label="Refuse" variant="neutral" size="sm" disabled disabledReason={NOTHING_SIGNS} />
                <ButtonAction label="Sign declaration" size="sm" disabled disabledReason={NOTHING_SIGNS} />
              </HorizontalStack>
            </>
          )}
        </VerticalStack>
      </Collapsible>
    </Card>
  );
}
