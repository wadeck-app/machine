import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFakeExtensionPort } from '../lib/signer/fakePort.js';
import { PortError, type ExtensionPort } from '../lib/signer/port.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { ExtensionStatus } from './ExtensionStatus.js';

// The one permanent place that says whether the signer extension is there (the pages that sign): a badge, the switch of the route, and the
// install steps behind "Install the extension". It asks the extension itself, with the route ON or OFF.

const absentPort = (code: 'no-extension' | 'chrome-error' = 'no-extension'): ExtensionPort => ({
  send: () => Promise.reject(new PortError(code, 'x')),
  detect: async () => ({ state: code === 'no-extension' ? 'absent' : 'unknown', code, reason: code === 'no-extension' ? 'this browser has no extension with the expected id' : 'chrome said: boom' }),
});

beforeEach(() => {
  signerRoute.reset();
});
afterEach(() => {
  signerRoute.reset();
});

const draw = () => render(<ExtensionStatus />);

describe('ExtensionStatus', () => {
  it('route OFF, extension absent: Not installed, the reason in one line, the steps behind Install the extension', async () => {
    signerRoute.setPort(absentPort());
    draw();
    const status = await screen.findByTestId('extension-status');
    await waitFor(() => expect(status).toHaveTextContent('Not installed'));
    expect(status).toHaveTextContent('This browser has no extension with the expected id.');
    expect(screen.queryByText(/chrome:\/\/extensions/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /Install the extension/ }));
    expect(screen.getByText(/chrome:\/\/extensions/)).toBeInTheDocument();
  });

  it('says why when the detection fails for another reason than absence', async () => {
    signerRoute.setPort(absentPort('chrome-error'));
    draw();
    expect(await screen.findByText(/Chrome said: boom/)).toBeInTheDocument();
  });

  it('extension present and paired: Paired, no install steps', async () => {
    signerRoute.setPort(await createFakeExtensionPort());
    draw();
    await waitFor(() => expect(screen.getByTestId('extension-status')).toHaveTextContent('Paired'));
    expect(screen.queryByRole('button', { name: /Install the extension/ })).toBeNull();
  });

  it('the switch turns the extension route on and off (the one setting of the signing dialogs)', async () => {
    signerRoute.setPort(absentPort());
    draw();
    const sw = await screen.findByRole('switch', { name: /Sign with the extension/ });
    expect(sw).not.toBeChecked();
    await userEvent.click(sw);
    expect(signerRoute.enabled()).toBe(true);
    await waitFor(() => expect(screen.getByRole('switch', { name: /Sign with the extension/ })).toBeChecked());
  });
});
