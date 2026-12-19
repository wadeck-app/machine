import React from 'react';
import { ButtonAction, HorizontalStack, Popover, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { sortNetwork, type NetworkMachine } from '../lib/networkState.js';
import { DetailText, NameChip, SeenText, StateBadge } from './NetworkBadge.js';

export interface NetworkViewProps {
  machines: NetworkMachine[];
  nowMs: number;
}

/** Variant "strip": one chip per machine (icon and name; the offline ones grey), the details of all of them in ONE popover. */
export function NetworkStrip({ machines, nowMs }: NetworkViewProps) {
  const sorted = sortNetwork(machines, 'name');
  return (
    <HorizontalStack wrap gap="gap-2" align="items-center" role="group" ariaLabel="Other machines">
      <Text size="sm" tone="muted" text="Machines" />
      {sorted.map((m) => (
        <NameChip key={m.uuid} machine={m} nowMs={nowMs} />
      ))}
      <Popover
        ariaLabel="State of the other machines"
        align="start"
        width="lg"
        trigger={<ButtonAction label="Details" variant="ghost" size="xs" />}
      >
        <VerticalStack gap="gap-3" divided>
          {sortNetwork(machines, 'state').map((m) => (
            <VerticalStack key={m.uuid} gap="gap-1">
              <HorizontalStack gap="gap-2" align="items-center" wrap>
                <Text weight="semibold" text={m.name} />
                <StateBadge machine={m} />
                <SeenText machine={m} nowMs={nowMs} />
              </HorizontalStack>
              <DetailText machine={m} />
            </VerticalStack>
          ))}
        </VerticalStack>
      </Popover>
    </HorizontalStack>
  );
}
