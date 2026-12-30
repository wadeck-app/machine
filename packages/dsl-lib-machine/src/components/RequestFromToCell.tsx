import React from 'react';
import { Badge, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import type { TableRow } from '../lib/requestsTableRows.js';
import { MachineName } from './MachineName.js';

export type Reachability = Record<string, { state: string; text: string }> | undefined;

export function RequestFromToCell({ r, reachability }: { r: TableRow; reachability: Reachability }) {
  const reach = r.src.kind === 'held' && r.src.row.machine !== undefined ? reachability?.[r.src.row.machine.uuid] : undefined;
  return (
    <VerticalStack gap="gap-0.5" align="items-start">
      {/* Two lines: who asked, then toward whom. The column stays narrow so the command keeps its room at 1024 px. */}
      <Text block tone="inherit" wrap="never" text="">
        <MachineName name={r.from} />
      </Text>{' '}
      <Text block tone="inherit" wrap="never" text="">
        <Text text="->" tone="muted" /> <MachineName name={r.to} />
      </Text>
      {/* Only a channel that is NOT direct is worth a badge (via relay, unknown): a direct one is the normal case and says nothing. */}
      {reach !== undefined && reach.state !== 'direct' && <Badge label={reach.state === 'not-direct' ? 'via relay' : 'unknown'} variant={reach.state === 'not-direct' ? 'warning' : 'default'} tone="subtle" title={`Reachability: ${reach.text}`} />}
    </VerticalStack>
  );
}
