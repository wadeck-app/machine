import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeExtensionPort, type FakeExtension } from '../lib/signer/fakePort.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { InlineAllowForm } from './InlineAllowForm.js';
import { PassphraseSigner } from './PassphraseSigner.js';

// The in-place forms with `signOnlyWithExtension` ON: no passphrase field in the page, the extension signs.

let fake: FakeExtension;
beforeEach(async () => {
  fake = await createFakeExtensionPort();
  signerRoute.reset();
  signerRoute.setPort(fake);
  signerRoute.setEnabled(true);
});
afterEach(() => signerRoute.reset());

const identity = () => ({ adminKeyId: fake.keyId, adminPublicKey: fake.publicKey });

describe('InlineAllowForm with the extension', () => {
  it('has NO passphrase field; the button reads Sign with extension and calls onSubmit with a take() that returns null', async () => {
    const onSubmit = vi.fn();
    render(<InlineAllowForm label="Allow ls" fixedChoice={{ kind: 'once', customKind: 'duration', customText: '' }} extensionIdentity={identity()} onSubmit={onSubmit} onCancel={() => undefined} />);
    expect(screen.queryByLabelText('Admin passphrase')).toBeNull();
    const button = await screen.findByRole('button', { name: 'Sign with extension' });
    await waitFor(() => expect(button).toBeEnabled());
    await userEvent.click(button);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const take = onSubmit.mock.calls[0]?.[1] as () => string | null;
    expect(take()).toBeNull();
  });

  it('not paired: Pair the extension instead, and Sign stays disabled', async () => {
    fake.behavior.paired = false;
    render(<InlineAllowForm label="Allow ls" fixedChoice={{ kind: 'once', customKind: 'duration', customText: '' }} extensionIdentity={identity()} onSubmit={() => undefined} onCancel={() => undefined} />);
    expect(await screen.findByTestId('signer-unpaired')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign with extension' })).toBeDisabled();
  });

  it('an absent extension: the blocking notice, no field, Sign disabled', async () => {
    fake.behavior.installed = false;
    render(<InlineAllowForm label="Allow ls" fixedChoice={{ kind: 'once', customKind: 'duration', customText: '' }} extensionIdentity={identity()} onSubmit={() => undefined} onCancel={() => undefined} />);
    expect(await screen.findByTestId('signer-absent')).toBeInTheDocument();
    expect(screen.queryByLabelText('Admin passphrase')).toBeNull();
    expect(screen.getByRole('button', { name: 'Sign with extension' })).toBeDisabled();
  });
});

describe('PassphraseSigner with the extension', () => {
  it('shows a loud notice and NO passphrase field (it types the passphrase in the page, which the setting forbids)', () => {
    render(<PassphraseSigner readKeyFile={async () => ""} keyFileUrl="/key" registration={{} as never} />);
    expect(screen.getByText(/Signing only with the extension is on.*passphrase typed in the page/s)).toBeInTheDocument();
    expect(screen.queryByLabelText('Admin passphrase')).toBeNull();
  });
});
