import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFakeExtensionPort, type FakeExtension } from '../lib/signer/fakePort.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { HeaderActionsHost } from '../testHeaderActions.js';
import { describedTip } from '../testTooltip.js';
import { ConfirmSignModal } from './ConfirmSignModal.js';
import { ExtensionKeyChip, EXTENSION_CHIP_TIP } from './ExtensionKeyChip.js';

// What the signer extension does to the shared signing surfaces, setting ON, with a fake extension: an action that cannot use it yet is blocked with the way out, and the key chip says the
// key is held by the extension. The Allow of a request with the extension is covered by InlineAllowFormExtension.test.tsx (the form the one table opens). The tests that drove the Allow
// panel of layout A (present, not paired, absent, refused in the popup) went with layout A.

let fake: FakeExtension;

beforeEach(async () => {
  fake = await createFakeExtensionPort();
  signerRoute.reset();
  signerRoute.setPort(fake);
  signerRoute.setEnabled(true);
});
afterEach(() => {
  signerRoute.reset();
});

describe('an action that cannot use the extension yet, setting ON', () => {
  it('is blocked with the way out, never the passphrase field', async () => {
    render(<ConfirmSignModal title="Revoke" details={[]} warning="" confirmLabel="Sign and revoke" onConfirm={() => undefined} onCancel={() => undefined} />);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/cannot sign with the extension yet/)).toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Admin passphrase')).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Sign and revoke' })).toBeDisabled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Turn off signing only with the extension' }));
    expect(await within(dialog).findByLabelText('Admin passphrase')).toBeInTheDocument();
  });
});

describe('the key chip with the extension', () => {
  it('says Unlocked in the extension, no countdown, the tooltip says the extension holds the time, Lock now locks it', async () => {
    render(<HeaderActionsHost><ExtensionKeyChip /></HeaderActionsHost>);
    const label = await screen.findByText('Unlocked in the extension');
    expect(label.textContent).not.toMatch(/\d:\d\d/);
    expect(describedTip(label)).toBe(EXTENSION_CHIP_TIP);
    await act(async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Lock now' }));
    });
    await waitFor(() => expect(screen.queryByText('Unlocked in the extension')).toBeNull());
    expect(fake.behavior.unlocked).toBe(false);
  });

  it('draws nothing while the key is locked', async () => {
    fake.behavior.unlocked = false;
    render(<HeaderActionsHost><ExtensionKeyChip /></HeaderActionsHost>);
    await waitFor(() => expect(fake.received.length).toBeGreaterThan(0));
    expect(screen.queryByText('Unlocked in the extension')).toBeNull();
  });
});
