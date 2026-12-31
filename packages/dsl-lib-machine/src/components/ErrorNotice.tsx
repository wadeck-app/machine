import React from 'react';
import { Collapsible, Notice, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { splitTechnical } from '../lib/signer/bodySigner.js';
import { REFUSED_LINE } from '../lib/adminFailure.js';

/** The red box of a failed signing: the words for the person in the box, what the extension said verbatim (when the message carries it) folded under "Show more". */
export function ErrorNotice({ message }: { message: string }) {
  // The person's own Refuse is not a failure (MACH-338).
  if (message === REFUSED_LINE) {
    return <Notice variant="default" label={message} />;
  }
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
