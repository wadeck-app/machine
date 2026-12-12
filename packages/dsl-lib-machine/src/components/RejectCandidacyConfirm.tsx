import React, { useEffect, useRef } from 'react';
import { ButtonAction, Card, HorizontalStack, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { CardTitle } from './forks/CardTitle.js';
import { FocusRoot } from './forks/FocusRoot.js';

// The confirmation of a rejection, INLINE on the Candidacies page (a modal over the page hid the timeline): a named region under the table that NAMES the machine
// ("Reject mac-m2?"), with the consequence, Cancel and a Reject button. It replaces the generic "Please confirm" of the page action, whose text cannot say which machine it is
// about. A rejection only restricts (hard rule 4): no signature, no passphrase. Nothing blocks the page while it is open.

export interface RejectCandidacyConfirmProps {
  /** The name the candidate chose for itself. */
  name: string;
  /** The person confirmed: the page action runs. */
  onConfirm: () => void;
  /** Cancel. */
  onCancel: () => void;
}

export function RejectCandidacyConfirm({ name, onConfirm, onCancel }: RejectCandidacyConfirmProps) {
  const region = useRef<HTMLElement>(null);
// The focus goes to the region itself (its name is read, maybe far below the row): Enter without thinking never rejects, the person reaches Cancel or Reject by Tab.
  useEffect(() => {
    region.current?.focus();
  }, []);
  const title = `Reject ${name}?`;
  return (
    <FocusRoot ref={region} as="section" label={title}>
      <Card
        padding="md"
        header={<CardTitle title={title} />}
        footer={
          <HorizontalStack gap="gap-2" justify="justify-end">
            <ButtonAction label="Cancel" variant="secondary" onClick={onCancel} />
            <ButtonAction label="Reject" variant="danger" onClick={onConfirm} />
          </HorizontalStack>
        }
      >
        {/* The 1rem under the sentence (the old mb-4) is the padding of this stack. */}
        <VerticalStack gap="gap-0" paddingBottom="lg">
          <Text inlineCode size="sm" block wrap="words" text={`${name} is refused and must post a new candidacy to ask again (\`machine join --resume\` on it).`} />
        </VerticalStack>
      </Card>
    </FocusRoot>
  );
}
