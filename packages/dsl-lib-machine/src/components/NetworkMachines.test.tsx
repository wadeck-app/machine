import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { NetworkMachine } from '../lib/networkState.js';
import { NetworkMachines } from './NetworkMachines.js';

const NOW = 1_000_000_000;
const m = (name: string, kind: NetworkMachine['kind'], extra: Partial<NetworkMachine> = {}): NetworkMachine => ({ uuid: `u-${name}`, name, kind, label: kind === 'offline' ? 'Offline' : kind === 'online' ? 'Online' : 'Unreachable', detail: `detail of ${name}`, count: 0, ...extra });
const mixed = [m('thinkcentre', 'online'), m('pc-wfollonier', 'offline', { seenAt: NOW / 1000 - 5 * 3600 }), m('pi-lab', 'unreachable')];

describe('NetworkMachines: the variants of the state of the other machines', () => {
  it('current draws nothing (the page keeps its own lines)', () => {
    const { container } = render(<NetworkMachines layout="current" machines={mixed} nowMs={NOW} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('no machine draws nothing, whatever the variant', () => {
    for (const layout of ['strip', 'table', 'exceptions'] as const) {
      const { container, unmount } = render(<NetworkMachines layout={layout} machines={[]} nowMs={NOW} />);
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
  });

  it('strip: one chip per machine, the state in its name, never "slow to answer" for an offline machine', () => {
    render(<NetworkMachines layout="strip" machines={mixed} nowMs={NOW} />);
    expect(screen.getByLabelText('pc-wfollonier: Offline, last seen 5 h ago')).toBeInTheDocument();
    expect(screen.getByLabelText('thinkcentre: Online')).toBeInTheDocument();
    expect(screen.queryByText(/slow to answer/i)).toBeNull();
  });

  it('table: a row per machine with its state and last seen time', () => {
    render(<NetworkMachines layout="table" machines={mixed} nowMs={NOW} />);
    expect(screen.getByText('pc-wfollonier')).toBeInTheDocument();
    expect(screen.getByText('5 h ago')).toBeInTheDocument();
    expect(screen.getByText('Unreachable')).toBeInTheDocument();
  });

  it('exceptions: one sentence when all answered', () => {
    render(<NetworkMachines layout="exceptions" machines={[m('a', 'online'), m('b', 'online')]} nowMs={NOW} />);
    expect(screen.getByText('All 2 machines answered')).toBeInTheDocument();
  });

  it('exceptions: the problems by cause, the offline machines only counted until the fold is open', () => {
    render(<NetworkMachines layout="exceptions" machines={mixed} nowMs={NOW} />);
    expect(screen.getByText('1 of 3 machines answered')).toBeInTheDocument();
    expect(screen.getByText('Not answering')).toBeInTheDocument();
    expect(screen.getByText('1 offline')).toBeInTheDocument();
    expect(screen.queryByText('pc-wfollonier')).toBeNull();
  });
});
