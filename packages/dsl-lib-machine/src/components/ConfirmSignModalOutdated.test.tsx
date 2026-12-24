import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DOMAINS_BEFORE_THE_LIST, SIGNER_DOMAINS } from '@wadeck-app/machine-webcrypto';
import { createFakeExtensionPort, type FakeExtension } from '../lib/signer/fakePort.js';
import { signerRoute } from '../lib/signer/signerRoute.js';
import { APP_CORE_SHELL_GLOBAL } from '../lib/shellApi.js';
import { ConfirmSignModal } from './ConfirmSignModal.js';

// The signing dialog with an extension older than the page: before any click, no Sign, the banner with the way out; Check again brings Sign back once the build is current.

let fake: FakeExtension;
beforeEach(async () => {
  Reflect.set(globalThis, APP_CORE_SHELL_GLOBAL, { elevate: async () => undefined, fetcher: async () => ({ outFolder: 'C:\\cfg\\signer-extension', expectedVersion: '2026.12.24-80-bbbbbbbb', canRefresh: true }) });
  fake = await createFakeExtensionPort({ behavior: { extVersion: '2026.12.22-66-aaaaaaaa', domains: undefined, signs: [...DOMAINS_BEFORE_THE_LIST] } });
  signerRoute.reset();
  signerRoute.setPort(fake);
  signerRoute.setEnabled(true);
});
afterEach(() => {
  signerRoute.reset();
  Reflect.deleteProperty(globalThis, APP_CORE_SHELL_GLOBAL);
});

const draw = (onConfirm = () => undefined) => render(<ConfirmSignModal title="Allow" details={[]} warning="" confirmLabel="Sign" extensionSigning onConfirm={onConfirm} onCancel={() => undefined} />);

describe('ConfirmSignModal with an extension older than the page', () => {
  it('shows the banner and a Sign that cannot be clicked, nothing is sent to sign', async () => {
    let confirmed = 0;
    draw(() => void confirmed++);
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByTestId('extension-outdated')).toHaveTextContent('Your signer extension is out of date');
    const sign = within(dialog).getByRole('button', { name: 'Sign with extension' });
    expect(sign).toBeDisabled();
    await userEvent.click(sign);
    expect(confirmed).toBe(0);
    expect(fake.received.filter((m) => (m as { type?: string }).type !== 'status')).toEqual([]);
  });

  it('Check again enables Sign once the extension reports the whole list', async () => {
    draw();
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByTestId('extension-outdated');
    fake.behavior.domains = [...SIGNER_DOMAINS];
    fake.behavior.signs = undefined;
    await userEvent.click(within(dialog).getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(within(dialog).queryByTestId('extension-outdated')).toBeNull());
    expect(within(dialog).getByRole('button', { name: 'Sign with extension' })).toBeEnabled();
  });
});
