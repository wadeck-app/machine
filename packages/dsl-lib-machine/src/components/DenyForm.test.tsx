import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { AllowApi } from '../lib/allowFlow.js';
import { DenyForm } from './DenyForm.js';

// A failed Deny (refused PIN, daemon answer) reports the LAST ATTEMPT, not the data: the owner presses Confirm deny again. The form (dsl-ui Form) must not treat the failure as
// a blocking error, or the second press would never reach the daemon.

function fakeApi(elevate: AllowApi['elevate']): { api: AllowApi; post: ReturnType<typeof vi.fn> } {
  const post = vi.fn(async () => ({}));
  return { api: { elevate, get: vi.fn(async () => ({})), post }, post };
}

describe('DenyForm retry', () => {
  it('a refused PIN is reported with the fix, nothing is posted, and the same button can be pressed again: the second press posts and reports the Deny', async () => {
    const elevate = vi.fn<AllowApi['elevate']>().mockRejectedValueOnce(new Error('Sensitive action cancelled: PIN not entered')).mockResolvedValue(undefined);
    const { api, post } = fakeApi(elevate);
    const onDenied = vi.fn();
    render(<DenyForm id="aaaa1111" api={api} onCancel={vi.fn()} onDenied={onDenied} />);
    await userEvent.type(screen.getByLabelText(/reason/i), 'not now');

    await userEvent.click(screen.getByRole('button', { name: 'Confirm deny' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/PIN not entered.*Confirm deny again/);
    expect(post).not.toHaveBeenCalled();
    expect(onDenied).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Confirm deny' })).toBeEnabled());

    await userEvent.click(screen.getByRole('button', { name: 'Confirm deny' }));
    await waitFor(() => expect(onDenied).toHaveBeenCalledWith('not now'));
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith('/deny', { id: 'aaaa1111', reason: 'not now' });
    expect(elevate).toHaveBeenCalledTimes(2);
  });

  it('a reason that is refused (accent) is reported and the owner can fix it and press again', async () => {
    const { api, post } = fakeApi(vi.fn(async () => undefined));
    const onDenied = vi.fn();
    render(<DenyForm id="aaaa1111" api={api} onCancel={vi.fn()} onDenied={onDenied} />);
    const field = screen.getByLabelText(/reason/i);
    await userEvent.type(field, String.fromCharCode(99, 97, 102, 233));
    await userEvent.click(screen.getByRole('button', { name: 'Confirm deny' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/printable ASCII/);
    expect(post).not.toHaveBeenCalled();

    await userEvent.clear(field);
    await userEvent.type(field, 'cafe');
    await userEvent.click(screen.getByRole('button', { name: 'Confirm deny' }));
    await waitFor(() => expect(onDenied).toHaveBeenCalledWith('cafe'));
  });
});
