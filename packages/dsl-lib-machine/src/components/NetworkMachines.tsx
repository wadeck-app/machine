import React from 'react';
import { NetworkExceptions } from './NetworkExceptions.js';
import { NetworkStrip, type NetworkViewProps } from './NetworkStrip.js';
import { NetworkTable } from './NetworkTable.js';
import type { NetworkLayout } from './useNetworkLayout.js';

/** The state of the other machines, in the variant of the A/B test `network-machines`. `current` draws nothing here: the wait line and the failure lines of the page are today's. */
export function NetworkMachines({ layout, machines, nowMs }: NetworkViewProps & { layout: NetworkLayout }) {
  if (layout === 'current' || machines.length === 0) {
    return null;
  }
  switch (layout) {
    case 'strip':
      return <NetworkStrip machines={machines} nowMs={nowMs} />;
    case 'table':
      return <NetworkTable machines={machines} nowMs={nowMs} />;
    case 'exceptions':
      return <NetworkExceptions machines={machines} nowMs={nowMs} />;
    default:
      throw new Error(`unknown network layout: ${String(layout)}`);
  }
}
