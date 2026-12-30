import React from 'react';
import { Badge, HorizontalStack, Text, VerticalStack, type BadgeVariant } from '@wadeck-app/dsl-ui';
import type { ResultRow } from '../lib/networksFlow.js';

const STATE_VARIANT: Record<string, BadgeVariant> = { direct: 'success', 'not-direct': 'warning', pending: 'default' };

export function NetworkResultRows({ rows }: { rows: ResultRow[] }) {
  return (
    <VerticalStack gap="gap-1" role="list" ariaLabel="Reachability after the switch">
      {rows.map((r) => (
        <HorizontalStack key={r.uuid} wrap align="items-center" gap="gap-2" role="listitem">
          <Text size="sm" weight="semibold" text={r.name} />
          <Badge variant={STATE_VARIANT[r.state] ?? 'default'} label={r.state === 'pending' ? 'Checking' : r.state === 'direct' ? 'Reachable' : 'Not reachable'} />
          <Text size="sm" tone="muted" text={`via ${r.via}: ${r.text}`} />
        </HorizontalStack>
      ))}
    </VerticalStack>
  );
}
