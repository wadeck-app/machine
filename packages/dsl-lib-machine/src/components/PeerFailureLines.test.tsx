import React from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { peerFailureLines } from '../lib/peerFailureLines.js';
import { PeerFailureLines } from './PeerFailureLines.js';

const lines = (unlocked = false) => peerFailureLines([{ name: 'mac-m2', message: 'cannot reach mac-m2: cannot connect to "mac-m2"' }, { name: 'thinkcentre', message: 'thinkcentre does not list you as a notice recipient' }], { self: 'yoga6', unlocked });

describe('PeerFailureLines (MACH-214)', () => {
  it('writes the line of each machine in place; Retry only for the unreachable one (Unlock and Refresh are the controls above the lists)', async () => {
    const onRetry = vi.fn();
    render(<PeerFailureLines lines={lines()} onRetry={onRetry} />);
    const mac = screen.getByRole('group', { name: 'mac-m2 did not answer' });
    expect(within(mac).getByText('mac-m2 is unreachable: its requests are not shown.')).toBeVisible();
    await userEvent.click(within(mac).getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    const think = screen.getByRole('group', { name: 'thinkcentre did not answer' });
    expect(within(think).queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('the fix of a machine that does not list this one is an existing command in a copy block', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<PeerFailureLines lines={lines()} onRetry={() => undefined} />);
    const think = screen.getByRole('group', { name: 'thinkcentre did not answer' });
    expect(within(think).getByText('machine admin notify-to yoga6')).toBeVisible();
    await userEvent.click(within(think).getByRole('button', { name: 'Copy the command for thinkcentre' }));
    expect(writeText).toHaveBeenCalledWith('machine admin notify-to yoga6');
  });

  it('nothing to say, nothing drawn', () => {
    const { container } = render(<PeerFailureLines lines={[]} onRetry={() => undefined} />);
    expect(container).toBeEmptyDOMElement();
  });
});
