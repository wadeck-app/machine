import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { deliveryFailureOf } from '@wadeck-app/machine-core';
import { describe, expect, it, vi } from 'vitest';
import { FailedDeliveryNotice } from './FailedDeliveryNotice.js';

// A policy that was signed and is NOT in force on its target, after a delivery that failed (T2): the cause and the next step are IN the row, the action is the one that can work.

const view = (kind: Parameters<typeof deliveryFailureOf>[0]['kind']) => deliveryFailureOf({ kind, machine: 'thinkcentre', version: 6, cause: 'HTTP 503', remoteVersion: 50, reason: 'install-refused', command: 'machine admin distribute --policy /p.json' });
const mount = (kind: Parameters<typeof view>[0], over: Partial<React.ComponentProps<typeof FailedDeliveryNotice>> = {}) => render(<FailedDeliveryNotice view={view(kind)} details={['Cause: HTTP 503']} onAllowAgain={vi.fn()} onDismiss={vi.fn()} {...over} />);

describe('FailedDeliveryNotice', () => {
  it('stale-base: the line, the next step and Reload and allow again, which opens the Allow again; no Retry delivery, no "See Details"', async () => {
    const onAllowAgain = vi.fn();
    mount('stale-base', { onAllowAgain });
    expect(screen.getByText('thinkcentre changed after it was read (it is at version 50): nothing is in force')).toBeInTheDocument();
    expect(screen.getByText(/Allow it again: the page reads its policy first/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry delivery' })).toBeNull();
    expect(screen.queryByText(/See Details/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Reload and allow again' }));
    expect(onAllowAgain).toHaveBeenCalledTimes(1);
  });

  it('a copy action copies the exact command and says so', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    mount('relay-refused');
    await userEvent.click(screen.getByRole('button', { name: 'Copy command' }));
    expect(writeText).toHaveBeenCalledWith('machine admin distribute --policy /p.json');
    expect(await screen.findByText('Command copied.')).toBeInTheDocument();
  });

  it('a clipboard that fails is said, with the way out', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => { throw new Error('denied'); } }, configurable: true });
    mount('refused');
    await userEvent.click(screen.getByRole('button', { name: 'Copy command' }));
    expect(await screen.findByText(/Could not copy \(denied\): select the command and copy it by hand\./)).toBeInTheDocument();
  });

  it('Dismiss is always there and the Details hold the cause', async () => {
    const onDismiss = vi.fn();
    mount('refused', { onDismiss });
    await userEvent.click(screen.getByText('Details'));
    expect(screen.getByText('Cause: HTTP 503')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('refuses a retry kind: Retry delivery needs the policy the daemon kept, which a failed delivery does not leave', () => {
    expect(() => mount('offline')).toThrow(/Retry delivery/);
  });
});
