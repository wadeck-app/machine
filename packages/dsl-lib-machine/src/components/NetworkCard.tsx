import React from 'react';
import { Badge, ButtonAction, Card, CodeBlock, HorizontalStack, Notice, Text, VerticalStack } from '@wadeck-app/dsl-ui';
import { effectLines, emptyNetworkLines, notOnNetwork, type NetworkData, type NetworksData } from '../lib/networksFlow.js';
import { NetworkPeerLine } from './NetworkPeerLine.js';

export function NetworkCard({ data, network, switching, onSwitch }: { data: NetworksData; network: NetworkData; switching: string | undefined; onSwitch: (name: string) => void }) {
  const canSwitch = !network.active && network.problem === undefined;
  return (
    <Card padding="sm" border>
      <VerticalStack gap="gap-2" ariaLabel={`Network ${network.name}`}>
        <HorizontalStack wrap align="items-center" gap="gap-2">
          <Text weight="semibold" text={network.name} />
          {network.active ? <Badge variant="success" label="Active" /> : null}
          <Text size="xs" tone="muted" text={network.exists ? network.file : `${network.file} (no file yet)`} />
        </HorizontalStack>
        {network.problem !== undefined ? <Notice variant={network.active ? 'danger' : 'warning'} label={network.problem} /> : null}
        {network.problem === undefined && network.peers.length > 0 ? (
          <VerticalStack gap="gap-1">
            {network.peers.map((p) => (
              <NetworkPeerLine key={p.uuid} name={p.name} addresses={p.addresses} />
            ))}
          </VerticalStack>
        ) : null}
        {network.problem === undefined && network.peers.length === 0 ? (
          <VerticalStack gap="gap-1">
            {emptyNetworkLines(network, data.commands).map((line) => (line.includes('`') ? <CodeBlock key={line} text={line.slice(line.indexOf('`') + 1, line.lastIndexOf('`'))} wrap copyPlacement="end" copyLabel={`Copy the command that pins a peer in ${network.name}`} /> : <Text key={line} size="sm" tone="muted" text={line} />))}
          </VerticalStack>
        ) : null}
        {/* Machines this one knows that are pinned only in another network: elsewhere, not offline (MACH-197). */}
        {network.active
          ? notOnNetwork(data).map((o) => (
              <VerticalStack key={o.uuid} gap="gap-1" ariaLabel={`${o.name} is not on this network`}>
                <Text size="sm" text={`${o.name}: ${o.text}`} />
                <Text size="sm" tone="muted" text={o.fix} />
                <CodeBlock text={o.command} wrap copyPlacement="end" copyLabel={`Copy the command that pins ${o.name} here`} />
              </VerticalStack>
            ))
          : null}
        {/* The effect is said before the click; a network that cannot be used gets the sentence that says to fix it, and no button. */}
        {!network.active ? (
          <VerticalStack gap="gap-1">
            {effectLines(data, network).map((line) => (
              <Text key={line} size="sm" tone="muted" text={line} />
            ))}
          </VerticalStack>
        ) : null}
        {canSwitch ? (
          <HorizontalStack>
            <ButtonAction label={switching === network.name ? 'Switching...' : `Switch to ${network.name}`} ariaLabel={`Switch to the network ${network.name}`} variant="primary" size="sm" disabled={switching !== undefined} onClick={() => onSwitch(network.name)} />
          </HorizontalStack>
        ) : null}
      </VerticalStack>
    </Card>
  );
}
