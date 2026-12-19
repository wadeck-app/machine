import React from 'react';
import { HorizontalStack, Text } from '@wadeck-app/dsl-ui';
import { sortNetwork, type NetworkMachine } from '../lib/networkState.js';
import { NameChip } from './NetworkBadge.js';

export interface NetworkViewProps {
  machines: NetworkMachine[];
  nowMs: number;
}

/** Variant "strip": one chip per machine (icon and name; the offline ones grey), the details of each one in the tooltip of its chip. */
export function NetworkStrip({ machines, nowMs }: NetworkViewProps) {
  const sorted = sortNetwork(machines, 'name');
  return (
    <HorizontalStack wrap gap="gap-2" align="items-center" role="group" ariaLabel="Other machines">
      <Text size="sm" tone="muted" text="Machines" />
      {sorted.map((m) => (
        <NameChip key={m.uuid} machine={m} nowMs={nowMs} />
      ))}
    </HorizontalStack>
  );
}
