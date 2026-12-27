import React from 'react';
import { Collapsible, Notice, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { splitTechnical } from '../lib/signer/bodySigner.js';

/** The red box of a failed signing: the words for the person in the box, what the extension said verbatim (when the message carries it) folded under "Show more". */
export function ErrorNotice({ message }: { message: string }) {
  const { plain, technical } = splitTechnical(message);
  if (technical === undefined) {
    return <Notice variant="danger" label={plain} />;
  }
  return (
    <VerticalStack gap="gap-1">
      <Notice variant="danger" label={plain} />
      <Collapsible title="Show more">
        <Text size="sm" tone="muted" text={technical} />
      </Collapsible>
    </VerticalStack>
  );
}
