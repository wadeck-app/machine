import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { NetworkMachine } from '../lib/networkState.js';
import { NetworkStrip } from './NetworkStrip.js';

const NOW = 1_000_000_000;
const m = (name: string, kind: NetworkMachine['kind'], extra: Partial<NetworkMachine> = {}): NetworkMachine => ({ uuid: `u-${name}`, name, kind, label: kind === 'offline' ? 'Offline' : kind === 'online' ? 'Online' : 'Unreachable', detail: `detail of ${name}`, count: 0, ...extra });
const mixed = [m('thinkcentre', 'online'), m('pc-wfollonier', 'offline', { seenAt: NOW / 1000 - 5 * 3600 }), m('pi-lab', 'unreachable')];

describe('NetworkStrip: the state of the other machines', () => {
  it('no machine draws nothing', () => {
    const { container } = render(<NetworkStrip machines={[]} nowMs={NOW} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('one chip per machine, the state in its name, never "slow to answer" for an offline machine', () => {
    render(<NetworkStrip machines={mixed} nowMs={NOW} />);
    expect(screen.getByLabelText('pc-wfollonier: Offline, last seen 5 h ago')).toBeInTheDocument();
    expect(screen.getByLabelText('thinkcentre: Online')).toBeInTheDocument();
    expect(screen.queryByText(/slow to answer/i)).toBeNull();
  });

  it('the details are the dsl-ui tooltip of EACH chip (state, last seen, detail), and there is no separate Details button', async () => {
    render(<NetworkStrip machines={mixed} nowMs={NOW} />);
    expect(screen.queryByRole('button', { name: 'Details' })).toBeNull();
    await userEvent.hover(screen.getByLabelText('pc-wfollonier: Offline, last seen 5 h ago'));
    expect(await screen.findByText('detail of pc-wfollonier')).toBeInTheDocument();
  });

  it('a chip being read turns a spinner icon (Badge loadingStyle spinner, no orbit ring) in place of its state icon and says so, the others keep theirs; the name on the chip never changes', () => {
    const { container } = render(<NetworkStrip machines={[m('thinkcentre', 'online', { loading: true }), m('mac-m2', 'online')]} nowMs={NOW} />);
    const reading = screen.getByLabelText('thinkcentre: Online, reading now');
    expect(reading).toHaveAttribute('data-loading', 'spinner');
    expect(reading).toHaveAttribute('aria-busy', 'true');
    expect(reading.querySelectorAll('[data-loading-icon]')).toHaveLength(1);
    expect(reading.querySelectorAll('svg')).toHaveLength(1);
    expect(reading).toHaveTextContent('thinkcentre');
    expect(screen.getByLabelText('mac-m2: Online')).not.toHaveAttribute('data-loading');
    expect(container.querySelectorAll('[data-loading]')).toHaveLength(1);
  });
});
