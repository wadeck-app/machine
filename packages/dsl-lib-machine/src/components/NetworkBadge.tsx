import React from 'react';
import { Badge, Tooltip, type BadgeVariant } from '@wadeck-app/dsl-ui';
import { seenText, type NetworkKind, type NetworkMachine } from '../lib/networkState.js';

// One look per state, by shape (icon) and colour: an offline machine is grey (known, nothing to wait for), only what needs a look is coloured.
const VARIANT: Record<NetworkKind, BadgeVariant> = { online: 'success', offline: 'default', unreachable: 'danger', slow: 'warning', unknown: 'default' };
const ICON: Record<NetworkKind, string> = { online: 'circle-check', offline: 'circle-off', unreachable: 'circle-x', slow: 'clock', unknown: 'circle-help' };

/** The machine as a chip: its icon and its name; the dsl-ui tooltip of the chip holds the state, the last seen time and the detail. */
export function NameChip({ machine, nowMs }: { machine: NetworkMachine; nowMs: number }) {
  const seen = seenText(machine.seenAt, nowMs);
  const reading = machine.loading === true;
  const title = `${machine.label}${seen === '' ? '' : `, ${machine.kind === 'online' ? 'checked' : 'last seen'} ${seen}`}${reading ? ', reading now' : ''}`;
  return (
    <Tooltip maxWidth="md" rows={[{ label: 'State', value: reading ? `${machine.label} (reading now)` : machine.label }, ...(seen === '' ? [] : [{ label: machine.kind === 'online' ? 'Checked' : 'Last seen', value: seen }]), { label: 'Detail', value: machine.detail }]}>
      {/* Being read: the colour stays the state's (last answer, or Slow); a loader icon turns in place of the state icon (no ring, same size and layout, so nothing around the chip moves). */}
      <Badge size="sm" label={machine.name} variant={VARIANT[machine.kind]} tone="subtle" icon={ICON[machine.kind]} loading={reading} loadingStyle="spinner" ariaLabel={`${machine.name}: ${title}`} data={{ kind: machine.kind }} focusable />
    </Tooltip>
  );
}
