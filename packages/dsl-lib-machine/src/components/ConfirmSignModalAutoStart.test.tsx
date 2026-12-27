import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeExtensionPort } from '../lib/signer/fakePort.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { ConfirmSignModal } from './ConfirmSignModal.js';

// MACH-305: a dialog with nothing to choose or type opens the extension window by itself (the popup is the one place of decision): no page-side click in between.

const onConfirm = vi.fn();
const draw = (props: Partial<React.ComponentProps<typeof ConfirmSignModal>> = {}) => (
  <ConfirmSignModal title="Revoke" details={[]} warning="" confirmLabel="Sign and revoke" extensionSigning onConfirm={onConfirm} onCancel={() => undefined} {...props} />
);

beforeEach(async () => {
  onConfirm.mockReset();
  signerRoute.reset();
  signerRoute.setPort(await createFakeExtensionPort());
  signerRoute.setEnabled(true);
});
afterEach(() => {
  signerRoute.reset();
});

describe('autoStartExtension', () => {
  it('calls onConfirm once, with no passphrase, as soon as the extension is usable', async () => {
    render(draw({ autoStartExtension: true }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(onConfirm.mock.calls[0]?.[0]()).toBeNull();
  });

  it('does not start again after a failure or a dismissed window; the button starts it again', async () => {
    const view = render(draw({ autoStartExtension: true }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    view.rerender(draw({ autoStartExtension: true, busy: true }));
    view.rerender(draw({ autoStartExtension: true, busy: false, error: 'The extension window was closed. Nothing was signed.' }));
    await new Promise((r) => setTimeout(r, 20));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: 'Review in extension' }));
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });

  it('does nothing by itself without the prop: the button reads Review in extension and one click starts it', async () => {
    render(draw());
    const button = await screen.findByRole('button', { name: 'Review in extension' });
    await waitFor(() => expect(button).toBeEnabled());
    expect(onConfirm).not.toHaveBeenCalled();
    await userEvent.click(button);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('waits while the confirm is disabled', async () => {
    const view = render(draw({ autoStartExtension: true, confirmDisabled: true }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Review in extension' })).toBeDisabled());
    await new Promise((r) => setTimeout(r, 20));
    expect(onConfirm).not.toHaveBeenCalled();
    view.rerender(draw({ autoStartExtension: true, confirmDisabled: false }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
  });

  it('does not start when the extension route is off (the passphrase is asked)', async () => {
    signerRoute.setEnabled(false);
    render(draw({ autoStartExtension: true }));
    await new Promise((r) => setTimeout(r, 20));
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
