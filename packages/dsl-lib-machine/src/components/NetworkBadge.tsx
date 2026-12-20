import React from 'react';
import { Badge, Text, Tooltip, type BadgeVariant } from '@wadeck-app/dsl-ui';
import { seenText, type NetworkKind, type NetworkMachine } from '../lib/networkState.js';

// One look per state, by shape (icon) and colour: an offline machine is grey (known, nothing to wait for), only what needs a look is coloured.
const VARIANT: Record<NetworkKind, BadgeVariant> = { online: 'success', offline: 'default', unreachable: 'danger', slow: 'warning', reading: 'info', unknown: 'default' };
const ICON: Record<NetworkKind, string> = { online: 'circle-check', offline: 'circle-off', unreachable: 'circle-x', slow: 'clock', reading: 'loader-circle', unknown: 'circle-help' };

/** The state of one machine as a badge: its icon and its word. */
export function StateBadge({ machine }: { machine: NetworkMachine }) {
  return <Badge size="sm" label={machine.label} variant={VARIANT[machine.kind]} tone="subtle" icon={ICON[machine.kind]} data={{ kind: machine.kind }} />;
}

/** The machine as a chip: its icon and its name; the dsl-ui tooltip of the chip holds the state, the last seen time and the detail. */
export function NameChip({ machine, nowMs }: { machine: NetworkMachine; nowMs: number }) {
  const seen = seenText(machine.seenAt, nowMs);
  const reading = machine.loading === true;
  const title = `${machine.label}${seen === '' ? '' : `, ${machine.kind === 'online' ? 'checked' : 'last seen'} ${seen}`}${reading ? ', reading now' : ''}`;
  return (
    <Tooltip maxWidth="md" rows={[{ label: 'State', value: reading ? `${machine.label} (reading now)` : machine.label }, ...(seen === '' ? [] : [{ label: machine.kind === 'online' ? 'Checked' : 'Last seen', value: seen }]), { label: 'Detail', value: machine.detail }]}>
      {/* Being read: only the icon changes (same size, the name and the colour stay), so nothing around the chip moves. */}
      <Badge size="sm" label={machine.name} variant={VARIANT[machine.kind]} tone="subtle" icon={reading ? ICON.reading : ICON[machine.kind]} ariaLabel={`${machine.name}: ${title}`} data={{ kind: machine.kind, ...(reading ? { loading: true } : {}) }} focusable />
    </Tooltip>
  );
}

/** "last seen 5 h ago" (offline, unreachable) or "checked 8 s ago" (online); nothing when the data does not say. */
export function SeenText({ machine, nowMs, dash = false }: { machine: NetworkMachine; nowMs: number; dash?: boolean }) {
  const seen = seenText(machine.seenAt, nowMs);
  if (seen === '') {
    return dash ? <Text size="sm" tone="muted" text="-" /> : null;
  }
  return <Text size="sm" tone="muted" text={seen} tabular />;
}

/** The one detail of a machine, as the fold shows it: the whole text, monospace, wrapping. */
export function DetailText({ machine }: { machine: NetworkMachine }) {
  return (
    <Text block tone="inherit" wrap="words" text="">
      <Text mono size="xs" tone="muted" text={machine.detail} />
    </Text>
  );
}
