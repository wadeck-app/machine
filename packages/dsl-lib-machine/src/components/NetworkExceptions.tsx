import React from 'react';
import { Badge, Collapsible, HorizontalStack, Icon, Text, VerticalStack, type BadgeVariant } from '@wadeck-app/dsl-ui';
import { networkSummary, seenText, type NetworkGroup } from '../lib/networkState.js';
import { DetailText } from './NetworkBadge.js';
import type { NetworkViewProps } from './NetworkStrip.js';

const VARIANT: Record<NetworkGroup['kind'], BadgeVariant> = { unreachable: 'danger', slow: 'warning', offline: 'default', reading: 'info', unknown: 'default' };

function GroupFold({ group, nowMs }: { group: NetworkGroup; nowMs: number }) {
  const offline = group.kind === 'offline';
  const names = group.machines.map((m) => m.name).join(', ');
  return (
    <Collapsible
      header={
        <HorizontalStack gap="gap-2" align="items-center" wrap>
          <Badge size="sm" tone="subtle" variant={VARIANT[group.kind]} label={offline ? `${group.machines.length} offline` : group.title} />
          {/* The offline ones are folded: their names are in the fold. */}
          {!offline && <Text size="sm" text={names} />}
        </HorizontalStack>
      }
    >
      <VerticalStack gap="gap-2" paddingX="md" paddingY="sm">
        {group.machines.map((m) => (
          <VerticalStack key={m.uuid} gap="gap-1">
            <Text size="sm" text={`${m.name}${m.seenAt === undefined ? '' : `, last seen ${seenText(m.seenAt, nowMs)}`}`} />
            <DetailText machine={m} />
          </VerticalStack>
        ))}
      </VerticalStack>
    </Collapsible>
  );
}

/** Variant "exceptions": nothing but one line when all is well; else the machines with a problem grouped by cause, the offline ones folded under "N offline". */
export function NetworkExceptions({ machines, nowMs }: NetworkViewProps) {
  const summary = networkSummary(machines);
  if (summary.allOk) {
    return (
      <HorizontalStack gap="gap-2" align="items-center">
        <Icon name="circle-check" tone="success" />
        <Text size="sm" tone="muted" text={summary.line} live />
      </HorizontalStack>
    );
  }
  return (
    <VerticalStack gap="gap-1" role="group" ariaLabel="Other machines">
      <Text size="sm" tone="muted" text={summary.line} live />
      {summary.groups.map((g) => (
        <GroupFold key={g.kind} group={g} nowMs={nowMs} />
      ))}
    </VerticalStack>
  );
}
