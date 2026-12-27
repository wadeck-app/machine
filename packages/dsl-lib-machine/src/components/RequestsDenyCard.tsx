import React from 'react';
import { Card, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { denyCardTitle } from '../lib/requestsTableText.js';
import { DenyForm } from './DenyForm.js';
import type { RequestsTableController } from './useRequestsTable.js';

/** The card under the table that asks the reason of a Deny of requests somebody waits for (once for the batch). */
export function RequestsDenyCard({ c }: { c: RequestsTableController }) {
  const denying = c.s.denying;
  if (denying === null) {
    return null;
  }
  const answering = denying.filter((r) => r.src.kind !== 'refused').length;
  return (
    <Card padding="sm">
      <VerticalStack gap="gap-2">
        <Text size="sm" text={denyCardTitle(denying)} />
        <DenyForm
          id={denying.map((r) => r.key).join(',')}
          api={c.api}
          who={answering === 1 ? 'the caller' : 'the callers'}
          send={(reason) => c.a.sendDeny(denying, reason)}
          onCancel={() => c.s.setDenying(null)}
          onDenied={(reason) => c.a.denied(denying, reason)}
        />
      </VerticalStack>
    </Card>
  );
}
